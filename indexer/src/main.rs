use anyhow::Result;
use tracing::info;
use tracing_subscriber::EnvFilter;

fn main() -> Result<()> {
    let _ = dotenvy::dotenv();

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_env("LOG_LEVEL").unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let chain_id = std::env::var("CHAIN_ID").unwrap_or_else(|_| "1".to_string());

    info!(chain_id, "Axon Explorer indexer starting on chain {chain_id}");

    // TODO: wire up tasks (block_follower, backfill_worker, event_decoder,
    // ingestion_bus, db_writer, fanout_publisher) and run the tokio runtime.

    Ok(())
}
