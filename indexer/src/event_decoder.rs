//! Event decoder.
//!
//! Three-tier decode:
//! 1. Look up the contract's ABI in Postgres (cached in-process). On hit,
//!    decode against the matching event by topic-0; emit named params,
//!    `decode_confidence = 100`.
//! 2. Fall back to the 4byte.directory lookup keyed by topic-0. On match,
//!    parse the Solidity signature into an `Event` and decode against it.
//!    Emit best-effort named/unnamed params, `decode_confidence = 50`.
//! 3. Undecoded: preserve the raw log fields, `decode_confidence = 0`.
//!
//! All three paths produce a `DecodedEvent` — undecoded events are not
//! dropped. See `docs/ARCHITECTURE.md` §2.1 (event decoder).

use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use alloy::dyn_abi::{DynSolValue, EventExt};
use alloy::json_abi::{Event as AbiEvent, JsonAbi};
use alloy::primitives::{Address, B256};
use alloy::rpc::types::Log;
use anyhow::Result;
use chrono::{DateTime, Utc};
use dashmap::DashMap;
use serde_json::{json, Map, Value as JsonValue};
use sqlx::{PgPool, Row};
use tokio::sync::Mutex;
use tracing::{debug, warn};

use crate::decoded_bus::{DecodedBlockBatch, DecodedBus, DecodedMessage};
use crate::ingestion_bus::{IngestionMessage, RawBlockBatch, RawBusReceiver};

/// Event status (mirrors the SQL enum). v1 only ever emits `Confirmed`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, sqlx::Type)]
#[sqlx(type_name = "event_status", rename_all = "lowercase")]
pub enum EventStatus {
    Pending,
    Confirmed,
    Dropped,
    Finalized,
}

#[derive(Debug, Clone)]
pub struct DecodedEvent {
    pub chain_id: u32,
    pub block_number: u64,
    pub block_timestamp: DateTime<Utc>,
    pub transaction_hash: [u8; 32],
    pub transaction_index: u32,
    pub log_index: u32,
    pub contract_address: [u8; 20],
    pub event_signature: Option<[u8; 32]>,
    pub event_name: Option<String>,
    pub decoded_params: Option<JsonValue>,
    pub raw_topics: Vec<[u8; 32]>,
    pub raw_data: Vec<u8>,
    pub status: EventStatus,
    pub decode_confidence: u8,
}

pub struct Decoder {
    pool: PgPool,
    /// `None` means we've already checked the DB and the contract has no ABI.
    abi_cache: DashMap<Address, Option<Arc<JsonAbi>>>,
    /// 4byte.directory lookup cache. `None` means we tried and got nothing.
    four_byte_cache: DashMap<B256, Option<Arc<AbiEvent>>>,
    http: reqwest::Client,
    /// 4byte.directory is sometimes slow. We don't want the decode pipeline to
    /// block on it forever, so we use a single shared mutex to serialize
    /// network lookups for a given topic. Decoding remains parallel across
    /// other topics.
    four_byte_lock: Mutex<()>,
}

impl Decoder {
    pub fn new(pool: PgPool) -> Result<Self> {
        let http = reqwest::Client::builder()
            .user_agent("axon-explorer-indexer/0.1 (+https://github.com/poldo/axon-explorer)")
            .timeout(Duration::from_secs(5))
            .build()?;
        Ok(Self {
            pool,
            abi_cache: DashMap::new(),
            four_byte_cache: DashMap::new(),
            http,
            four_byte_lock: Mutex::new(()),
        })
    }

    pub async fn decode(
        &self,
        log: &Log,
        chain_id: u64,
        block_number: u64,
        block_timestamp: DateTime<Utc>,
    ) -> DecodedEvent {
        let contract_address = log.inner.address;
        let raw_topics: Vec<[u8; 32]> = log.inner.data.topics().iter().map(|t| t.0).collect();
        let event_signature = log.inner.data.topics().first().map(|t| t.0);
        let raw_data = log.inner.data.data.to_vec();

        let transaction_hash = log.transaction_hash.map(|h| h.0).unwrap_or([0u8; 32]);
        let transaction_index = log.transaction_index.unwrap_or(0) as u32;
        let log_index = log.log_index.unwrap_or(0) as u32;

        let mut decoded = DecodedEvent {
            chain_id: chain_id as u32,
            block_number,
            block_timestamp,
            transaction_hash,
            transaction_index,
            log_index,
            contract_address: contract_address.0.into(),
            event_signature,
            event_name: None,
            decoded_params: None,
            raw_topics: raw_topics.clone(),
            raw_data: raw_data.clone(),
            status: EventStatus::Confirmed,
            decode_confidence: 0,
        };

        // ABI path
        if let Some(topic_0) = event_signature.map(B256::from) {
            if let Some(abi) = self.lookup_abi(&contract_address).await {
                if let Some((name, params)) = decode_against_abi(&abi, topic_0, log) {
                    decoded.event_name = Some(name);
                    decoded.decoded_params = Some(params);
                    decoded.decode_confidence = 100;
                    return decoded;
                }
            }

            // 4byte fallback
            if let Some(event) = self.lookup_4byte(topic_0).await {
                if let Some((name, params)) = decode_against_event(&event, log) {
                    decoded.event_name = Some(name);
                    decoded.decoded_params = Some(params);
                    decoded.decode_confidence = 50;
                    return decoded;
                }
            }
        }

        decoded
    }

    async fn lookup_abi(&self, address: &Address) -> Option<Arc<JsonAbi>> {
        if let Some(entry) = self.abi_cache.get(address) {
            return entry.clone();
        }
        let row = sqlx::query("SELECT abi FROM contracts WHERE chain_id = 1 AND address = $1")
            .bind(address.as_slice())
            .fetch_optional(&self.pool)
            .await
            .ok()
            .flatten();

        let abi: Option<Arc<JsonAbi>> = row.and_then(|row| {
            let raw: Option<JsonValue> = row.try_get("abi").ok();
            raw.and_then(|val| serde_json::from_value::<JsonAbi>(val).ok().map(Arc::new))
        });
        self.abi_cache.insert(*address, abi.clone());
        abi
    }

    async fn lookup_4byte(&self, topic_0: B256) -> Option<Arc<AbiEvent>> {
        if let Some(entry) = self.four_byte_cache.get(&topic_0) {
            return entry.clone();
        }

        let _guard = self.four_byte_lock.lock().await;
        // Re-check inside the lock: another task may have populated it while
        // we were waiting.
        if let Some(entry) = self.four_byte_cache.get(&topic_0) {
            return entry.clone();
        }

        let event = self.fetch_4byte(topic_0).await;
        self.four_byte_cache.insert(topic_0, event.clone());
        event
    }

    async fn fetch_4byte(&self, topic_0: B256) -> Option<Arc<AbiEvent>> {
        let hex_topic = format!("0x{}", hex::encode(topic_0.0));
        let url = format!(
            "https://www.4byte.directory/api/v1/event-signatures/?hex_signature={hex_topic}"
        );

        let response = match self.http.get(&url).send().await {
            Ok(r) => r,
            Err(err) => {
                debug!(error = %err, topic = %hex_topic, "4byte lookup failed");
                return None;
            }
        };
        if !response.status().is_success() {
            debug!(status = %response.status(), topic = %hex_topic, "4byte non-200");
            return None;
        }
        let body: serde_json::Value = match response.json().await {
            Ok(v) => v,
            Err(err) => {
                debug!(error = %err, "4byte parse failed");
                return None;
            }
        };

        let results = body.get("results")?.as_array()?;
        // Multiple results occasionally collide on a topic-0 prefix; prefer
        // the one with the lowest id (oldest registered, most likely canonical).
        let mut candidates: Vec<&serde_json::Value> = results.iter().collect();
        candidates.sort_by_key(|c| c.get("id").and_then(|v| v.as_i64()).unwrap_or(i64::MAX));
        for candidate in candidates {
            let sig = candidate.get("text_signature").and_then(|v| v.as_str())?;
            match AbiEvent::from_str(sig) {
                Ok(event) => return Some(Arc::new(event)),
                Err(err) => warn!(signature = sig, error = %err, "4byte signature unparseable"),
            }
        }
        None
    }
}

fn decode_against_abi(abi: &JsonAbi, topic_0: B256, log: &Log) -> Option<(String, JsonValue)> {
    let event = abi.events().find(|e| e.selector() == topic_0)?;
    decode_against_event(event, log)
}

fn decode_against_event(event: &AbiEvent, log: &Log) -> Option<(String, JsonValue)> {
    // alloy's ABI decoder occasionally panics (integer-overflow paths in
    // `dynamic/token.rs`) on malformed log data. Catch the unwind so one bad
    // log doesn't take down the decoder task. Treat panics as undecoded.
    let topics: Vec<_> = log.inner.data.topics().to_vec();
    let data = log.inner.data.data.clone();
    let event_owned = event.clone();
    let decoded = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || {
        event_owned.decode_log_parts(topics, &data, false)
    }))
    .ok()?
    .ok()?;
    let mut params = Map::new();
    let mut indexed_iter = decoded.indexed.into_iter();
    let mut body_iter = decoded.body.into_iter();
    for (i, input) in event.inputs.iter().enumerate() {
        let value = if input.indexed {
            indexed_iter.next()
        } else {
            body_iter.next()
        };
        let json = value.map(dyn_sol_to_json).unwrap_or(JsonValue::Null);
        let key = if input.name.is_empty() {
            format!("arg{i}")
        } else {
            input.name.clone()
        };
        params.insert(key, json);
    }
    Some((event.name.clone(), JsonValue::Object(params)))
}

/// Strip null bytes (`\u{0000}`) from any string inside this JSON value.
/// Postgres JSONB rejects strings containing ` ` even though they're
/// valid JSON; we never round-trip these back to raw form so the loss is
/// inconsequential (the raw bytes are still in `raw_data`/`raw_topics`).
pub fn sanitize_for_jsonb(value: &mut JsonValue) {
    match value {
        JsonValue::String(s) => {
            if s.contains('\0') {
                *s = s.replace('\0', "");
            }
        }
        JsonValue::Array(arr) => {
            for v in arr {
                sanitize_for_jsonb(v);
            }
        }
        JsonValue::Object(obj) => {
            for (_, v) in obj.iter_mut() {
                sanitize_for_jsonb(v);
            }
        }
        _ => {}
    }
}

/// Convert an alloy `DynSolValue` to a JSON-friendly representation. Numeric
/// types serialize as strings because uint256 doesn't fit in a JSON number.
pub fn dyn_sol_to_json(value: DynSolValue) -> JsonValue {
    match value {
        DynSolValue::Address(a) => json!(format!("0x{}", hex::encode(a.0))),
        DynSolValue::Function(f) => json!(format!("0x{}", hex::encode(f.0 .0))),
        DynSolValue::Bool(b) => json!(b),
        DynSolValue::Int(i, _) => json!(i.to_string()),
        DynSolValue::Uint(u, _) => json!(u.to_string()),
        DynSolValue::FixedBytes(bytes, size) => {
            json!(format!("0x{}", hex::encode(&bytes.0[..size])))
        }
        DynSolValue::Bytes(b) => json!(format!("0x{}", hex::encode(b))),
        DynSolValue::String(s) => json!(s),
        DynSolValue::Array(items) | DynSolValue::FixedArray(items) => {
            JsonValue::Array(items.into_iter().map(dyn_sol_to_json).collect())
        }
        DynSolValue::Tuple(items) => {
            JsonValue::Array(items.into_iter().map(dyn_sol_to_json).collect())
        }
    }
}

/// Decoder task. Consumes raw batches and rewinds from `raw_rx`, emits decoded
/// batches (or pass-through rewinds) on `decoded_bus`. Exits cleanly when the
/// raw side closes.
pub async fn run_decoder(
    decoder: Arc<Decoder>,
    mut raw_rx: RawBusReceiver,
    decoded_bus: DecodedBus,
) {
    while let Some(msg) = raw_rx.recv().await {
        match msg {
            IngestionMessage::Batch(batch) => {
                let decoded = decode_batch(&decoder, batch).await;
                if decoded_bus
                    .send(DecodedMessage::Batch(decoded))
                    .await
                    .is_err()
                {
                    break;
                }
            }
            IngestionMessage::Rewind(rewind) => {
                if decoded_bus
                    .send(DecodedMessage::Rewind(rewind))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        }
    }
    debug!("decoder task: raw bus closed, exiting");
}

async fn decode_batch(decoder: &Decoder, batch: RawBlockBatch) -> DecodedBlockBatch {
    let mut events = Vec::with_capacity(batch.logs.len());
    for log in &batch.logs {
        let decoded = decoder
            .decode(
                log,
                batch.chain_id,
                batch.block_number,
                batch.block_timestamp,
            )
            .await;
        events.push(decoded);
    }
    DecodedBlockBatch {
        chain_id: batch.chain_id,
        block_number: batch.block_number,
        block_hash: batch.block_hash,
        block_timestamp: batch.block_timestamp,
        events,
        is_reorg_replacement: batch.is_reorg_replacement,
    }
}
