//! TimescaleDB retention-policy reconciliation.
//!
//! SQL migrations are static — they can't read env vars at apply time — so the
//! initial migration creates policies with a sensible default of 3 days. At
//! every startup the indexer calls [`reconcile`] to compare the configured
//! `RETENTION_DAYS` against what's actually set in Timescale and update it if
//! they differ. With `RETENTION_DAYS=0`, retention is disabled by removing the
//! policy entirely.

use anyhow::{Context, Result};
use sqlx::{PgPool, Row};
use tracing::{info, warn};

const HYPERTABLES: &[&str] = &["events", "transactions", "blocks"];

pub async fn reconcile(pool: &PgPool, retention_days: u32) -> Result<()> {
    for table in HYPERTABLES {
        reconcile_one(pool, table, retention_days).await?;
    }
    Ok(())
}

async fn reconcile_one(pool: &PgPool, table: &str, retention_days: u32) -> Result<()> {
    let current_days = current_retention_days(pool, table).await?;

    match (current_days, retention_days) {
        (Some(existing), 0) => {
            warn!(
                table,
                existing_days = existing,
                "RETENTION_DAYS=0: removing retention policy (unbounded growth)"
            );
            remove_policy(pool, table).await?;
        }
        (None, 0) => {
            // Nothing to do — disabled and stays disabled.
        }
        (Some(existing), requested) if existing == requested as i64 => {
            info!(
                table,
                days = requested,
                "retention policy already up to date"
            );
        }
        (Some(_), requested) => {
            info!(
                table,
                days = requested,
                "updating retention policy to match RETENTION_DAYS"
            );
            remove_policy(pool, table).await?;
            add_policy(pool, table, requested).await?;
        }
        (None, requested) => {
            info!(
                table,
                days = requested,
                "no existing retention policy — adding one"
            );
            add_policy(pool, table, requested).await?;
        }
    }
    Ok(())
}

async fn current_retention_days(pool: &PgPool, table: &str) -> Result<Option<i64>> {
    // Timescale stores drop_after as a Postgres INTERVAL in the policy config
    // JSONB. We pull the interval back, then convert to days.
    let row = sqlx::query(
        r#"
        SELECT (config ->> 'drop_after')::interval AS drop_after
        FROM   timescaledb_information.jobs
        WHERE  proc_name = 'policy_retention'
          AND  hypertable_name = $1
        "#,
    )
    .bind(table)
    .fetch_optional(pool)
    .await
    .with_context(|| format!("reading retention policy for {table}"))?;

    let Some(row) = row else { return Ok(None) };
    let interval: sqlx::postgres::types::PgInterval = row
        .try_get::<sqlx::postgres::types::PgInterval, _>("drop_after")
        .context("decoding drop_after interval")?;

    // PgInterval is (months, days, microseconds). We treat months as 30 days
    // for the comparison, which matches Timescale's own coarsening; the value
    // is only used for equality checks against the configured day count.
    let days = (interval.months as i64) * 30
        + (interval.days as i64)
        + (interval.microseconds / 86_400_000_000);
    Ok(Some(days))
}

async fn remove_policy(pool: &PgPool, table: &str) -> Result<()> {
    sqlx::query("SELECT remove_retention_policy($1, if_exists => TRUE)")
        .bind(table)
        .execute(pool)
        .await
        .with_context(|| format!("removing retention policy for {table}"))?;
    Ok(())
}

async fn add_policy(pool: &PgPool, table: &str, days: u32) -> Result<()> {
    let interval = format!("{days} days");
    sqlx::query("SELECT add_retention_policy($1, $2::interval, if_not_exists => TRUE)")
        .bind(table)
        .bind(&interval)
        .execute(pool)
        .await
        .with_context(|| format!("adding retention policy for {table} ({interval})"))?;
    Ok(())
}
