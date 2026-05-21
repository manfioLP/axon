use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use axon_explorer_indexer::{
    block_follower::BlockFollower,
    db_writer::run_db_writer_with_cancel,
    decoded_bus::{DecodedBus, DecodedBusReceiver},
    env::Config,
    event_decoder::{run_decoder, Decoder},
    fanout_publisher::run_fanout_publisher,
    ingestion_bus::RawBus,
    retention, seed,
};
use sqlx::postgres::PgPoolOptions;
use sqlx::Row;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::{error, info, warn};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<()> {
    let config = Config::from_env().context("loading configuration from environment")?;

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_new(&config.log_level).unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    install_quiet_panic_hook();

    info!(
        chain_id = config.chain_id,
        retention_days = config.retention_days,
        "starting indexer"
    );

    let pool = PgPoolOptions::new()
        .max_connections(8)
        .connect(&config.database_url)
        .await
        .context("connecting to Postgres")?;

    ensure_timescaledb(&pool).await?;

    sqlx::migrate!("./migrations")
        .run(&pool)
        .await
        .context("running database migrations")?;

    retention::reconcile(&pool, config.retention_days).await?;

    seed::seed_well_known_contracts(&pool, config.chain_id).await?;

    info!(
        chain_id = config.chain_id,
        retention_days = config.retention_days,
        rpc_fallback_configured = config.rpc_fallback.is_some(),
        "ready"
    );

    // ---- Pipeline plumbing -------------------------------------------------
    // block_follower → raw_bus → decoder → decoded_bus → forwarder
    //                                                    ├── db_writer
    //                                                    └── fanout_publisher
    //
    // Forwarder pattern (Option B from API-PROMPTS.md §3.2): the decoder
    // produces to a single DecodedBus. A tiny forwarder task fan-outs each
    // message to two per-consumer mpsc channels. db_writer's channel uses
    // `send().await` (backpressure propagates upstream). fanout_publisher's
    // channel uses `try_send` and drops on full — fanout is best-effort
    // transport, the DB is the durable source of truth.

    let (raw_bus, raw_rx) = RawBus::new();
    let (decoded_bus, decoded_rx) = DecodedBus::new();
    let (writer_bus, writer_rx) = DecodedBus::new();
    let (fanout_bus, fanout_rx) = DecodedBus::with_capacity(4096);

    let cancel = CancellationToken::new();

    let decoder = Arc::new(Decoder::new(pool.clone()).context("constructing decoder")?);
    let decoder_task: JoinHandle<()> = tokio::spawn(run_decoder(decoder, raw_rx, decoded_bus));

    let forwarder_task: JoinHandle<()> = tokio::spawn(forward_decoded(
        decoded_rx,
        writer_bus,
        fanout_bus,
        cancel.clone(),
    ));

    let writer_pool = pool.clone();
    let writer_cancel = cancel.clone();
    let writer_task: JoinHandle<Result<()>> = tokio::spawn(run_db_writer_with_cancel(
        writer_pool,
        writer_rx,
        writer_cancel,
    ));

    let fanout_url = config.redis_url.clone();
    let fanout_cancel = cancel.clone();
    let fanout_task: JoinHandle<Result<()>> =
        tokio::spawn(run_fanout_publisher(fanout_url, fanout_rx, fanout_cancel));

    let follower = BlockFollower::new(raw_bus.clone(), config.clone());
    let follower_task: JoinHandle<Result<()>> = tokio::spawn(follower.run());

    drop(raw_bus);

    info!("indexer running; press Ctrl+C to stop");

    tokio::select! {
        result = tokio::signal::ctrl_c() => {
            result.context("listening for ctrl_c")?;
            info!("shutting down gracefully");
        }
        result = wait_join(&follower_task) => {
            error!(error = ?result, "block follower task ended unexpectedly");
        }
    }

    // Signal all consumers to drain + exit.
    cancel.cancel();

    follower_task.abort();
    let _ = follower_task.await;

    // Give consumers up to 10s to drain. Decoder is bound to the raw side
    // (already gone); the forwarder drops the decoded sender; writer +
    // fanout react to the cancellation token.
    let shutdown_deadline = Duration::from_secs(10);
    let shutdown_results = tokio::time::timeout(shutdown_deadline, async {
        let _ = decoder_task.await;
        let _ = forwarder_task.await;
        let _ = writer_task.await;
        let _ = fanout_task.await;
    })
    .await;

    if shutdown_results.is_err() {
        warn!(
            seconds = shutdown_deadline.as_secs(),
            "shutdown deadline exceeded; exiting anyway"
        );
    } else {
        info!("shutdown complete");
    }

    Ok(())
}

async fn forward_decoded(
    mut rx: DecodedBusReceiver,
    writer_bus: DecodedBus,
    fanout_bus: DecodedBus,
    cancel: CancellationToken,
) {
    let mut fanout_dropped: u64 = 0;
    loop {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                info!(fanout_dropped, "forwarder: shutdown requested, exiting");
                break;
            }
            maybe_msg = rx.recv() => {
                let Some(msg) = maybe_msg else {
                    info!(fanout_dropped, "forwarder: bus closed, exiting");
                    break;
                };

                // db_writer: backpressure-aware. If Postgres is slow, upstream
                // (decoder, then block follower) slows too. That's the right
                // behavior — we don't want to silently drop persistent state.
                if let Err(err) = writer_bus.send(msg.clone()).await {
                    warn!(error = %err, "forwarder: writer side closed");
                    break;
                }

                // fanout_publisher: best-effort. Try-send so a stalled Redis
                // doesn't block the DB write path. If we ever drop here, the
                // WebSocket clients catch up via cursor replay on reconnect.
                if let Err(_err) = fanout_bus.try_send(msg) {
                    fanout_dropped += 1;
                    if fanout_dropped.is_power_of_two() {
                        warn!(
                            dropped = fanout_dropped,
                            "forwarder: dropping fanout messages (Redis subscriber lagging)"
                        );
                    }
                }
            }
        }
    }
    // Drop the two buses so the consumers see their inputs close.
    drop(writer_bus);
    drop(fanout_bus);
}

async fn wait_join(handle: &JoinHandle<Result<()>>) -> anyhow::Error {
    while !handle.is_finished() {
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    anyhow!("block follower terminated")
}

/// Suppress the noisy panic messages alloy's ABI decoder occasionally prints
/// on malformed log data (integer-overflow paths in `dynamic/token.rs`). We
/// already catch these unwinds in the decoder and treat them as undecoded;
/// the stderr noise is just stack-trace clutter that obscures real logs.
/// Non-decoder panics still print and propagate normally.
fn install_quiet_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(loc) = info.location() {
            if loc.file().contains("alloy-dyn-abi") {
                return;
            }
        }
        default(info);
    }));
}

async fn ensure_timescaledb(pool: &sqlx::PgPool) -> Result<()> {
    let row = sqlx::query("SELECT extversion FROM pg_extension WHERE extname = 'timescaledb'")
        .fetch_optional(pool)
        .await
        .context("checking for timescaledb extension")?;

    match row {
        Some(row) => {
            let version: String = row.try_get("extversion").unwrap_or_default();
            info!(version = %version, "timescaledb extension present");
            Ok(())
        }
        None => {
            error!(
                "TimescaleDB extension is not installed in this database. \
                 The reference dev stack uses the `timescale/timescaledb` Docker image \
                 (see deploy/docker-compose.dev.yml). Self-hosters on plain Postgres \
                 must `CREATE EXTENSION timescaledb;` before starting the indexer."
            );
            std::process::exit(1);
            #[allow(unreachable_code)]
            Err(anyhow!("timescaledb extension missing"))
        }
    }
}
