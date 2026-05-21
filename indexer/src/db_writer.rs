//! Decoded-event DB writer.
//!
//! Consumes from the `DecodedBus`, buffers events, and flushes in batches.
//! Idempotent on the natural key `(chain_id, block_number, transaction_index,
//! log_index)` (and `block_timestamp` because Timescale requires the
//! partitioning column in the PK).
//!
//! Flush triggers (whichever comes first):
//! - 500 events buffered
//! - 2 seconds since the last flush
//!
//! Rewinds are applied immediately, before any buffered events, so they take
//! effect even if the buffer is in flight: we drain whatever's buffered for
//! the rewound range, then delete on the DB.
//!
//! Retry policy: 3 attempts with exponential backoff on transient Postgres
//! errors; on the fourth failure we panic, by design — the indexer's safety
//! story prefers crash-and-restart to silent data loss.

use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use sqlx::PgPool;
use tokio_util::sync::CancellationToken;
use tracing::{error, info, warn};

use crate::decoded_bus::{DecodedBlockBatch, DecodedBusReceiver, DecodedMessage};
use crate::event_decoder::{sanitize_for_jsonb, DecodedEvent};

const FLUSH_BATCH_SIZE: usize = 500;
const FLUSH_INTERVAL: Duration = Duration::from_secs(2);
const MAX_RETRIES: u32 = 3;
const INITIAL_BACKOFF: Duration = Duration::from_millis(250);

pub async fn run_db_writer(pool: PgPool, decoded_rx: DecodedBusReceiver) -> Result<()> {
    run_db_writer_with_cancel(pool, decoded_rx, CancellationToken::new()).await
}

/// Variant that honors a `CancellationToken`. When cancelled, we flush the
/// buffered events to Postgres and exit. The original signature is kept for
/// the integration tests which don't need graceful shutdown.
pub async fn run_db_writer_with_cancel(
    pool: PgPool,
    mut decoded_rx: DecodedBusReceiver,
    cancel: CancellationToken,
) -> Result<()> {
    info!(
        flush_batch_size = FLUSH_BATCH_SIZE,
        flush_interval_ms = FLUSH_INTERVAL.as_millis() as u64,
        "db_writer ready"
    );

    let mut buffer: Vec<DecodedEvent> = Vec::with_capacity(FLUSH_BATCH_SIZE);
    let mut last_flush = Instant::now();

    loop {
        let timeout = FLUSH_INTERVAL
            .checked_sub(last_flush.elapsed())
            .unwrap_or(Duration::from_millis(1));

        let msg = tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                info!(
                    buffered = buffer.len(),
                    "db_writer: shutdown requested, draining buffer"
                );
                if !buffer.is_empty() {
                    flush(&pool, &mut buffer).await?;
                }
                info!("db_writer: drained, exiting");
                return Ok(());
            }
            m = tokio::time::timeout(timeout, decoded_rx.recv()) => m,
        };

        match msg {
            Ok(Some(DecodedMessage::Batch(batch))) => {
                // Persist the block row first so foreign-keyless rows still get
                // a parent record. We do this even when events are 0.
                if let Err(err) = upsert_block(&pool, &batch).await {
                    error!(error = ?err, "failed to upsert block; will panic");
                    return Err(err);
                }
                buffer.extend(batch.events);

                if buffer.len() >= FLUSH_BATCH_SIZE {
                    flush(&pool, &mut buffer).await?;
                    last_flush = Instant::now();
                }
            }
            Ok(Some(DecodedMessage::Rewind(rewind))) => {
                warn!(
                    chain_id = rewind.chain_id,
                    from_block = rewind.from_block,
                    to_block = rewind.to_block,
                    "applying reorg rewind"
                );
                // Drop buffered events in the rewound range to keep our
                // in-memory state consistent with what we're about to delete.
                buffer.retain(|e| {
                    !(e.chain_id as u64 == rewind.chain_id
                        && e.block_number > rewind.to_block
                        && e.block_number <= rewind.from_block)
                });
                with_retries("rewind", || apply_rewind(&pool, rewind)).await?;
            }
            Ok(None) => {
                // Bus closed — final flush and exit.
                if !buffer.is_empty() {
                    flush(&pool, &mut buffer).await?;
                }
                info!("db_writer: bus closed, exiting");
                return Ok(());
            }
            Err(_elapsed) => {
                // Timer-driven flush.
                if !buffer.is_empty() {
                    flush(&pool, &mut buffer).await?;
                }
                last_flush = Instant::now();
            }
        }
    }
}

async fn flush(pool: &PgPool, buffer: &mut Vec<DecodedEvent>) -> Result<()> {
    if buffer.is_empty() {
        return Ok(());
    }
    let started = Instant::now();
    let count = buffer.len();
    let events = std::mem::take(buffer);
    with_retries("flush", || insert_events(pool, &events)).await?;
    info!(
        events = count,
        latency_ms = started.elapsed().as_millis() as u64,
        "db_writer: flushed"
    );
    Ok(())
}

async fn insert_events(pool: &PgPool, events: &[DecodedEvent]) -> Result<()> {
    if events.is_empty() {
        return Ok(());
    }

    // Compile-time-checked insert via `sqlx::query!`. Per-row loop inside one
    // transaction — at ~500 events this is a few ms total. A COPY-based path
    // is a future optimization for backfill volumes; for live streaming it
    // doesn't earn its complexity.
    let mut tx = pool.begin().await.context("begin tx")?;
    for e in events {
        let topics_array: Vec<Vec<u8>> = e.raw_topics.iter().map(|t| t.to_vec()).collect();
        let event_signature_opt = e.event_signature.as_ref().map(|s| s.as_slice());
        let mut decoded_params = e.decoded_params.clone();
        if let Some(ref mut params) = decoded_params {
            sanitize_for_jsonb(params);
        }
        sqlx::query!(
            r#"
            INSERT INTO events (
                chain_id, block_number, block_timestamp, transaction_hash,
                transaction_index, log_index, contract_address, event_signature,
                event_name, decoded_params, raw_topics, raw_data, status,
                decode_confidence
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
                $13::event_status, $14
            )
            ON CONFLICT DO NOTHING
            "#,
            e.chain_id as i32,
            e.block_number as i64,
            e.block_timestamp,
            e.transaction_hash.as_slice(),
            e.transaction_index as i32,
            e.log_index as i32,
            e.contract_address.as_slice(),
            event_signature_opt,
            e.event_name.as_deref(),
            decoded_params.as_ref(),
            &topics_array,
            e.raw_data.as_slice(),
            event_status_label(e.status) as &str,
            e.decode_confidence as i16,
        )
        .execute(&mut *tx)
        .await
        .context("insert event")?;
    }
    tx.commit().await.context("commit tx")?;
    Ok(())
}

fn event_status_label(status: crate::event_decoder::EventStatus) -> &'static str {
    use crate::event_decoder::EventStatus::*;
    match status {
        Pending => "pending",
        Confirmed => "confirmed",
        Dropped => "dropped",
        Finalized => "finalized",
    }
}

async fn upsert_block(pool: &PgPool, batch: &DecodedBlockBatch) -> Result<()> {
    // Block metadata in the decoded batch is limited for now (chain_id,
    // number, hash, timestamp). The block follower will expand this later
    // (parent hash, gas, miner, transaction count); we satisfy NOT NULL with
    // sentinel zeros until then. Tracked in SCAFFOLD_NOTES.md.
    with_retries("upsert_block", || async {
        sqlx::query!(
            r#"
            INSERT INTO blocks (
                chain_id, block_number, hash, parent_hash, "timestamp",
                gas_used, gas_limit, transaction_count
            )
            VALUES ($1, $2, $3, '\x'::bytea, $4, 0, 0, 0)
            ON CONFLICT DO NOTHING
            "#,
            batch.chain_id as i32,
            batch.block_number as i64,
            batch.block_hash.as_slice(),
            batch.block_timestamp,
        )
        .execute(pool)
        .await
        .map(|_| ())
        .map_err(anyhow::Error::from)
    })
    .await
}

async fn apply_rewind(pool: &PgPool, rewind: crate::ingestion_bus::RewindEvent) -> Result<()> {
    let mut tx = pool.begin().await.context("begin rewind tx")?;
    sqlx::query!(
        r#"DELETE FROM events
           WHERE chain_id = $1
             AND block_number > $2
             AND block_number <= $3"#,
        rewind.chain_id as i32,
        rewind.to_block as i64,
        rewind.from_block as i64,
    )
    .execute(&mut *tx)
    .await
    .context("delete rewound events")?;

    sqlx::query!(
        r#"DELETE FROM blocks
           WHERE chain_id = $1
             AND block_number > $2
             AND block_number <= $3"#,
        rewind.chain_id as i32,
        rewind.to_block as i64,
        rewind.from_block as i64,
    )
    .execute(&mut *tx)
    .await
    .context("delete rewound blocks")?;
    tx.commit().await.context("commit rewind tx")?;
    Ok(())
}

/// Retry an async op up to `MAX_RETRIES` times with exponential backoff. On
/// the (MAX_RETRIES+1)th failure we surface the error to the caller, which
/// will panic the writer task — matching the design note in
/// `docs/ARCHITECTURE.md` §2.1: prefer crash-and-restart to silent data loss.
async fn with_retries<F, Fut>(op: &str, mut f: F) -> Result<()>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<()>>,
{
    let mut backoff = INITIAL_BACKOFF;
    for attempt in 0..MAX_RETRIES {
        match f().await {
            Ok(()) => return Ok(()),
            Err(err) => {
                warn!(op, attempt, error = ?err, "db op failed, retrying");
                tokio::time::sleep(backoff).await;
                backoff *= 2;
            }
        }
    }
    // Final attempt: propagate the error.
    match f().await {
        Ok(()) => Ok(()),
        Err(err) => Err(anyhow!("{op} failed after {MAX_RETRIES} retries: {err:#}")),
    }
}
