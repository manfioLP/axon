//! db_writer integration tests.
//!
//! Marked `#[ignore]` so they don't run under `cargo test` by default —
//! they require a live Postgres + Timescale (the dev `docker-compose.dev.yml`).
//! Run with:
//!
//!   cargo test --test db_writer_test -- --ignored --nocapture
//!
//! All tests insert into the same `axon` database used by the indexer, but
//! against a synthetic chain_id (999) that doesn't collide with mainnet's
//! chain_id (1). Each test cleans up its synthetic rows on entry so reruns
//! are deterministic.

use axon_explorer_indexer::{
    db_writer::run_db_writer,
    decoded_bus::{DecodedBlockBatch, DecodedBus, DecodedMessage},
    event_decoder::{DecodedEvent, EventStatus},
    ingestion_bus::RewindEvent,
};
use chrono::{TimeZone, Utc};
use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;
use tokio::task::JoinHandle;

const TEST_DATABASE_URL: &str = "postgres://axon:axon@localhost:5432/axon";

/// Each test uses its own chain_id so they can run in parallel against the
/// shared dev database without colliding. Chain IDs > 100_000 are reserved for
/// tests; real chain IDs (mainnet=1, Base=8453, etc.) are all small numbers.
async fn setup(test_chain_id: u32) -> PgPool {
    let pool = PgPoolOptions::new()
        .max_connections(4)
        .connect(TEST_DATABASE_URL)
        .await
        .expect("connect to test database — is docker-compose.dev.yml up?");

    sqlx::query("DELETE FROM events WHERE chain_id = $1")
        .bind(test_chain_id as i32)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("DELETE FROM blocks WHERE chain_id = $1")
        .bind(test_chain_id as i32)
        .execute(&pool)
        .await
        .unwrap();
    pool
}

fn make_event(chain_id: u32, block_number: u64, log_index: u32, name: &str) -> DecodedEvent {
    let mut tx_hash = [0u8; 32];
    tx_hash[..8].copy_from_slice(&block_number.to_be_bytes());
    tx_hash[8..12].copy_from_slice(&log_index.to_be_bytes());
    DecodedEvent {
        chain_id,
        block_number,
        block_timestamp: Utc
            .timestamp_opt(1_700_000_000 + block_number as i64, 0)
            .unwrap(),
        transaction_hash: tx_hash,
        transaction_index: 0,
        log_index,
        contract_address: [0xAB; 20],
        event_signature: Some([0xCD; 32]),
        event_name: Some(name.to_string()),
        decoded_params: Some(serde_json::json!({ "n": block_number })),
        raw_topics: vec![[0xCD; 32]],
        raw_data: vec![0x01, 0x02, 0x03],
        status: EventStatus::Confirmed,
        decode_confidence: 100,
    }
}

fn make_batch(chain_id: u32, block_number: u64, events: Vec<DecodedEvent>) -> DecodedBlockBatch {
    DecodedBlockBatch {
        chain_id: chain_id as u64,
        block_number,
        block_hash: alloy::primitives::B256::from([(block_number & 0xff) as u8; 32]),
        block_timestamp: Utc
            .timestamp_opt(1_700_000_000 + block_number as i64, 0)
            .unwrap(),
        events,
        is_reorg_replacement: false,
    }
}

async fn count_events(pool: &PgPool, chain_id: u32) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM events WHERE chain_id = $1")
        .bind(chain_id as i32)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn block_numbers(pool: &PgPool, chain_id: u32) -> Vec<i64> {
    sqlx::query_scalar(
        "SELECT DISTINCT block_number FROM events WHERE chain_id = $1 ORDER BY block_number",
    )
    .bind(chain_id as i32)
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn spawn_writer(pool: PgPool) -> (DecodedBus, JoinHandle<()>) {
    let (bus, rx) = DecodedBus::new();
    let handle = tokio::spawn(async move {
        run_db_writer(pool, rx).await.unwrap();
    });
    (bus, handle)
}

#[tokio::test]
#[ignore]
async fn writes_decoded_events_back_intact() {
    const CHAIN_ID: u32 = 100_001;
    let pool = setup(CHAIN_ID).await;
    let (bus, handle) = spawn_writer(pool.clone()).await;

    let events = vec![
        make_event(CHAIN_ID, 100, 0, "Transfer"),
        make_event(CHAIN_ID, 100, 1, "Approval"),
        make_event(CHAIN_ID, 101, 0, "Transfer"),
    ];
    bus.send(DecodedMessage::Batch(make_batch(
        CHAIN_ID,
        100,
        events[..2].to_vec(),
    )))
    .await
    .unwrap();
    bus.send(DecodedMessage::Batch(make_batch(
        CHAIN_ID,
        101,
        events[2..].to_vec(),
    )))
    .await
    .unwrap();
    drop(bus);
    handle.await.unwrap();

    assert_eq!(count_events(&pool, CHAIN_ID).await, 3);
    let row: (Option<String>, i64) =
        sqlx::query_as("SELECT event_name, decode_confidence::bigint FROM events WHERE chain_id = $1 AND block_number = 100 AND log_index = 0")
            .bind(CHAIN_ID as i32)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(row.0.as_deref(), Some("Transfer"));
    assert_eq!(row.1, 100);
}

#[tokio::test]
#[ignore]
async fn rewind_deletes_only_the_rewound_range() {
    const CHAIN_ID: u32 = 100_002;
    let pool = setup(CHAIN_ID).await;
    let (bus, handle) = spawn_writer(pool.clone()).await;

    for n in 100..=110 {
        bus.send(DecodedMessage::Batch(make_batch(
            CHAIN_ID,
            n,
            vec![make_event(CHAIN_ID, n, 0, "Transfer")],
        )))
        .await
        .unwrap();
    }

    // Rewind blocks (104, 110] — i.e. 105..=110 should be gone, 100..=104 stays.
    bus.send(DecodedMessage::Rewind(RewindEvent {
        chain_id: CHAIN_ID as u64,
        from_block: 110,
        to_block: 104,
    }))
    .await
    .unwrap();
    drop(bus);
    handle.await.unwrap();

    let remaining = block_numbers(&pool, CHAIN_ID).await;
    assert_eq!(remaining, vec![100, 101, 102, 103, 104]);
}

#[tokio::test]
#[ignore]
async fn duplicate_events_are_idempotent() {
    const CHAIN_ID: u32 = 100_003;
    let pool = setup(CHAIN_ID).await;
    let (bus, handle) = spawn_writer(pool.clone()).await;

    let event = make_event(CHAIN_ID, 500, 0, "Transfer");
    bus.send(DecodedMessage::Batch(make_batch(
        CHAIN_ID,
        500,
        vec![event.clone()],
    )))
    .await
    .unwrap();
    bus.send(DecodedMessage::Batch(make_batch(
        CHAIN_ID,
        500,
        vec![event],
    )))
    .await
    .unwrap();
    drop(bus);
    handle.await.unwrap();

    assert_eq!(count_events(&pool, CHAIN_ID).await, 1);
}
