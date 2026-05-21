//! Environment-variable configuration.
//!
//! Loaded via `dotenvy` then validated. Required variables produce a clear
//! error pointing at `deploy/env.example`. Optional variables fall back to
//! documented defaults.

use std::env::VarError;

use anyhow::{anyhow, Context, Result};

#[derive(Debug, Clone)]
pub struct Config {
    pub chain_id: u64,
    pub rpc_primary: String,
    pub rpc_fallback: Option<String>,
    pub database_url: String,
    pub redis_url: String,
    pub retention_days: u32,
    pub backfill_start_block: Option<u64>,
    pub log_level: String,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let _ = dotenvy::dotenv();

        Ok(Self {
            chain_id: required_parsed("CHAIN_ID")?,
            rpc_primary: required("RPC_PRIMARY")?,
            rpc_fallback: optional("RPC_FALLBACK"),
            database_url: required("DATABASE_URL")?,
            redis_url: required("REDIS_URL")?,
            retention_days: optional_parsed("RETENTION_DAYS")?.unwrap_or(3),
            backfill_start_block: optional_parsed("BACKFILL_START_BLOCK")?,
            log_level: optional("LOG_LEVEL").unwrap_or_else(|| "info".to_string()),
        })
    }
}

fn required(key: &str) -> Result<String> {
    match std::env::var(key) {
        Ok(value) if !value.is_empty() => Ok(value),
        Ok(_) => Err(anyhow!(
            "{key} is set but empty — see deploy/env.example for the canonical list"
        )),
        Err(VarError::NotPresent) => Err(anyhow!(
            "{key} is required but not set — see deploy/env.example"
        )),
        Err(VarError::NotUnicode(_)) => Err(anyhow!("{key} is not valid UTF-8")),
    }
}

fn optional(key: &str) -> Option<String> {
    match std::env::var(key) {
        Ok(value) if !value.is_empty() => Some(value),
        _ => None,
    }
}

fn required_parsed<T>(key: &str) -> Result<T>
where
    T: std::str::FromStr,
    T::Err: std::fmt::Display,
{
    let raw = required(key)?;
    raw.parse::<T>()
        .map_err(|e| anyhow!("{key} is not a valid value: {e}"))
        .with_context(|| format!("parsing {key}={raw}"))
}

fn optional_parsed<T>(key: &str) -> Result<Option<T>>
where
    T: std::str::FromStr,
    T::Err: std::fmt::Display,
{
    match optional(key) {
        Some(raw) => raw
            .parse::<T>()
            .map(Some)
            .map_err(|e| anyhow!("{key} is not a valid value: {e}"))
            .with_context(|| format!("parsing {key}")),
        None => Ok(None),
    }
}
