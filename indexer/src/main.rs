use std::sync::Arc;

use anyhow::{anyhow, Context, Result};
use axon_explorer_indexer::{
    block_follower::BlockFollower,
    db_writer::run_db_writer,
    decoded_bus::DecodedBus,
    env::Config,
    event_decoder::{run_decoder, Decoder},
    ingestion_bus::RawBus,
    retention, seed,
};
use sqlx::postgres::PgPoolOptions;
use sqlx::Row;
use tokio::task::JoinHandle;
use tracing::{error, info};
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
    // block follower → raw_bus → decoder → decoded_bus → db_writer
    let (raw_bus, raw_rx) = RawBus::new();
    let (decoded_bus, decoded_rx) = DecodedBus::new();

    let decoder = Arc::new(Decoder::new(pool.clone()).context("constructing decoder")?);
    let decoder_task: JoinHandle<()> = tokio::spawn(run_decoder(decoder, raw_rx, decoded_bus));

    // db_writer is the first real consumer of the decoded bus.
    let writer_pool = pool.clone();
    let writer_task: JoinHandle<Result<()>> = tokio::spawn(run_db_writer(writer_pool, decoded_rx));

    let follower = BlockFollower::new(raw_bus.clone(), config.clone());
    let follower_task: JoinHandle<Result<()>> = tokio::spawn(follower.run());

    // Drop our copy so dropping the follower closes the raw side cleanly.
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

    follower_task.abort();
    let _ = follower_task.await;
    // Decoder exits when raw side closes; writer exits when decoded side closes.
    let _ = decoder_task.await;
    if let Err(err) = writer_task.await {
        error!(error = ?err, "db_writer task failed");
    }

    Ok(())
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
