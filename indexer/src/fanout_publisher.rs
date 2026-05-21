//! Redis fan-out publisher.
//!
//! Consumes from a dedicated `DecodedBusReceiver` clone and pushes each event
//! to a Redis pub/sub channel. The API's WebSocket layer subscribes to those
//! channels and fans them out to connected clients. The DB writer is a
//! separate consumer on a separate channel — see `main.rs`.
//!
//! Channel naming (from `docs/ARCHITECTURE.md` §3.4):
//!   - events:{chain_id}:{contract_address_lowercase_no_0x_prefix}
//!   - reorgs:{chain_id}
//!
//! Payload shape: matches the API's `EventSchema` (camelCase JSON).
//!
//! Redis errors are non-fatal: log + retry with backoff, drop the message if
//! we can't connect. The DB is the durable source of truth; Redis is best-
//! effort transport. See ARCHITECTURE.md §2.1 (fan-out publisher).

use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use redis::aio::MultiplexedConnection;
use redis::AsyncCommands;
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, warn};

use crate::decoded_bus::{DecodedBusReceiver, DecodedMessage};
use crate::event_decoder::{DecodedEvent, EventStatus};
use crate::ingestion_bus::RewindEvent;

const INITIAL_BACKOFF: Duration = Duration::from_secs(1);
const MAX_BACKOFF: Duration = Duration::from_secs(30);
const SUMMARY_INTERVAL: Duration = Duration::from_secs(60);

pub async fn run_fanout_publisher(
    redis_url: String,
    mut rx: DecodedBusReceiver,
    cancel: CancellationToken,
) -> Result<()> {
    let client = redis::Client::open(redis_url.clone())
        .with_context(|| format!("opening Redis client for {}", mask_url(&redis_url)))?;
    let mut conn = connect_with_retry(&client, &cancel).await?;

    info!(url = %mask_url(&redis_url), "fanout: connected to Redis");

    let mut published: u64 = 0;
    let mut contracts: std::collections::HashSet<[u8; 20]> = std::collections::HashSet::new();
    let mut last_summary = Instant::now();

    loop {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => {
                info!("fanout: shutdown requested, exiting");
                break;
            }
            maybe_msg = rx.recv() => {
                let Some(msg) = maybe_msg else {
                    info!("fanout: bus closed, exiting");
                    break;
                };
                match msg {
                    DecodedMessage::Batch(batch) => {
                        for event in batch.events {
                            let contract = event.contract_address;
                            let channel = event_channel(event.chain_id as u64, &contract);
                            let payload = serialize_event(&event);
                            match publish(&mut conn, &channel, &payload).await {
                                Ok(()) => {
                                    published += 1;
                                    contracts.insert(contract);
                                }
                                Err(err) => {
                                    warn!(
                                        channel,
                                        error = %err,
                                        "fanout: publish failed; will attempt reconnect"
                                    );
                                    if let Err(reason) = reconnect(&client, &mut conn, &cancel).await {
                                        warn!(error = %reason, "fanout: reconnect cancelled");
                                        return Ok(());
                                    }
                                    // Drop this single event rather than blocking the bus
                                    // while we retry. The DB still has it; clients catch up
                                    // via cursor replay on next subscribe.
                                    warn!(channel, "fanout: dropped event after reconnect");
                                }
                            }
                        }
                    }
                    DecodedMessage::Rewind(rewind) => {
                        let channel = reorg_channel(rewind.chain_id);
                        let payload = serialize_rewind(&rewind);
                        if let Err(err) = publish(&mut conn, &channel, &payload).await {
                            warn!(channel, error = %err, "fanout: reorg publish failed");
                        } else {
                            info!(
                                channel,
                                from_block = rewind.from_block,
                                to_block = rewind.to_block,
                                "fanout: published reorg"
                            );
                        }
                    }
                }

                if last_summary.elapsed() >= SUMMARY_INTERVAL {
                    info!(
                        events = published,
                        contracts = contracts.len(),
                        "fanout: published last {}s",
                        SUMMARY_INTERVAL.as_secs()
                    );
                    published = 0;
                    contracts.clear();
                    last_summary = Instant::now();
                }
            }
        }
    }

    if published > 0 {
        info!(
            events = published,
            contracts = contracts.len(),
            "fanout: published before shutdown"
        );
    }
    Ok(())
}

async fn publish(
    conn: &mut MultiplexedConnection,
    channel: &str,
    payload: &str,
) -> Result<(), redis::RedisError> {
    let _: () = conn.publish(channel, payload).await?;
    debug!(channel, bytes = payload.len(), "fanout: published");
    Ok(())
}

async fn connect_with_retry(
    client: &redis::Client,
    cancel: &CancellationToken,
) -> Result<MultiplexedConnection> {
    let mut backoff = INITIAL_BACKOFF;
    loop {
        tokio::select! {
            _ = cancel.cancelled() => return Err(anyhow::anyhow!("shutdown before Redis connect")),
            res = client.get_multiplexed_async_connection() => match res {
                Ok(conn) => return Ok(conn),
                Err(err) => {
                    warn!(error = %err, backoff_ms = backoff.as_millis() as u64, "fanout: connect failed; will retry");
                    tokio::select! {
                        _ = cancel.cancelled() => return Err(anyhow::anyhow!("shutdown during Redis backoff")),
                        _ = tokio::time::sleep(backoff) => {}
                    }
                    backoff = (backoff * 2).min(MAX_BACKOFF);
                }
            }
        }
    }
}

async fn reconnect(
    client: &redis::Client,
    conn: &mut MultiplexedConnection,
    cancel: &CancellationToken,
) -> Result<()> {
    let fresh = connect_with_retry(client, cancel).await?;
    *conn = fresh;
    info!("fanout: reconnected to Redis");
    Ok(())
}

fn event_channel(chain_id: u64, contract_address: &[u8; 20]) -> String {
    let mut s = format!("events:{chain_id}:");
    for b in contract_address {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

fn reorg_channel(chain_id: u64) -> String {
    format!("reorgs:{chain_id}")
}

/// Serialize a `DecodedEvent` to the camelCase JSON wire shape the API
/// consumes (see `api/src/schemas/event.ts`).
fn serialize_event(e: &DecodedEvent) -> String {
    let payload = serde_json::json!({
        "chainId": e.chain_id,
        "blockNumber": e.block_number,
        "blockTimestamp": format_ts(&e.block_timestamp),
        "transactionHash": hex0x(&e.transaction_hash),
        "transactionIndex": e.transaction_index,
        "logIndex": e.log_index,
        "contractAddress": hex0x(&e.contract_address),
        "eventSignature": e.event_signature.map(|s| hex0x(&s)),
        "eventName": e.event_name,
        "params": e.decoded_params,
        "status": status_str(e.status),
        "decodeConfidence": e.decode_confidence,
    });
    serde_json::to_string(&payload).expect("DecodedEvent JSON serialization should never fail")
}

fn serialize_rewind(r: &RewindEvent) -> String {
    let payload = serde_json::json!({
        "chainId": r.chain_id,
        "fromBlock": r.from_block,
        "toBlock": r.to_block,
    });
    serde_json::to_string(&payload).expect("RewindEvent JSON serialization should never fail")
}

fn status_str(s: EventStatus) -> &'static str {
    match s {
        EventStatus::Pending => "pending",
        EventStatus::Confirmed => "confirmed",
        EventStatus::Dropped => "dropped",
        EventStatus::Finalized => "finalized",
    }
}

fn hex0x(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(2 + bytes.len() * 2);
    s.push_str("0x");
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(&mut s, "{b:02x}");
    }
    s
}

fn format_ts(ts: &DateTime<Utc>) -> String {
    ts.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

fn mask_url(url: &str) -> String {
    if let Some(at) = url.rfind('@') {
        if let Some(scheme_end) = url.find("://") {
            return format!("{}://***@{}", &url[..scheme_end], &url[at + 1..]);
        }
    }
    url.to_string()
}
