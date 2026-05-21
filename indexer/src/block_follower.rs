//! Block follower task.
//!
//! Subscribes to `newHeads` on the primary WebSocket RPC, fetches logs for
//! each block, detects reorgs against a small in-memory ring buffer, and
//! dispatches `RawBlockBatch` / `RewindEvent` messages through the ingestion
//! bus. The follower owns the local notion of canonical chain tip — it is the
//! source of truth for what downstream consumers should treat as confirmed.
//!
//! Failure handling is intentionally simple: log + sleep with exponential
//! backoff on RPC errors, swap to the fallback provider if the primary refuses
//! to recover. Deep reorgs (>32 blocks) are rare on mainnet; if the ring
//! buffer can't find a common ancestor, we log an error and reset state
//! instead of crashing.

use std::collections::VecDeque;
use std::time::Duration;

use alloy::network::{primitives::HeaderResponse, BlockResponse, Ethereum};
use alloy::primitives::B256;
use alloy::providers::{Provider, ProviderBuilder, RootProvider, WsConnect};
use alloy::pubsub::PubSubFrontend;
use alloy::rpc::types::Filter;
use anyhow::{anyhow, Context, Result};
use chrono::{DateTime, TimeZone, Utc};
use futures_util::StreamExt;
use tracing::{error, info, warn};

use crate::env::Config;
use crate::ingestion_bus::{IngestionMessage, RawBlockBatch, RawBus, RewindEvent};

/// How many recent (number, hash) pairs we keep for reorg detection. 32 covers
/// every reorg that has actually been observed on Ethereum mainnet post-merge;
/// the unusual deeper reorgs are logged and handled by resetting state.
const REORG_BUFFER_DEPTH: usize = 32;

/// Initial backoff after an RPC error.
const BACKOFF_INITIAL: Duration = Duration::from_secs(1);
/// Cap on backoff. We want the indexer to retry forever, just not aggressively.
const BACKOFF_MAX: Duration = Duration::from_secs(30);
/// How many consecutive failures before swapping primary → fallback.
const SWAP_AFTER_FAILURES: u32 = 3;

type AlloyProvider = RootProvider<PubSubFrontend, Ethereum>;

pub struct BlockFollower {
    bus: RawBus,
    config: Config,
    /// Ring of recent canonical blocks. Oldest at front, newest at back.
    recent: VecDeque<(u64, B256)>,
}

impl BlockFollower {
    pub fn new(bus: RawBus, config: Config) -> Self {
        Self {
            bus,
            config,
            recent: VecDeque::with_capacity(REORG_BUFFER_DEPTH),
        }
    }

    /// Run until the bus is closed or the task is aborted.
    pub async fn run(mut self) -> Result<()> {
        validate_ws_url(&self.config.rpc_primary)?;
        if let Some(fallback) = self.config.rpc_fallback.as_deref() {
            validate_ws_url(fallback)?;
        }

        let mut use_fallback = false;
        let mut consecutive_failures = 0u32;
        let mut backoff = BACKOFF_INITIAL;

        loop {
            let url: String = if use_fallback {
                self.config
                    .rpc_fallback
                    .clone()
                    .expect("validated above when use_fallback is set")
            } else {
                self.config.rpc_primary.clone()
            };

            match self.run_session(&url).await {
                Ok(()) => {
                    // run_session only returns Ok when the bus is closed —
                    // that means we're shutting down cleanly.
                    info!("block follower: bus closed, exiting");
                    return Ok(());
                }
                Err(err) => {
                    consecutive_failures += 1;
                    warn!(
                        error = %err,
                        failures = consecutive_failures,
                        backoff_ms = backoff.as_millis() as u64,
                        which = if use_fallback { "fallback" } else { "primary" },
                        "block follower session ended with error; will retry"
                    );

                    if consecutive_failures >= SWAP_AFTER_FAILURES
                        && self.config.rpc_fallback.is_some()
                    {
                        use_fallback = !use_fallback;
                        consecutive_failures = 0;
                        info!(
                            now_using = if use_fallback { "fallback" } else { "primary" },
                            "swapping RPC providers after repeated failures"
                        );
                    }

                    tokio::time::sleep(backoff).await;
                    backoff = (backoff * 2).min(BACKOFF_MAX);
                }
            }
        }
    }

    async fn run_session(&mut self, ws_url: &str) -> Result<()> {
        let provider: AlloyProvider = ProviderBuilder::new()
            .on_ws(WsConnect::new(ws_url))
            .await
            .with_context(|| format!("connecting to RPC at {ws_url}"))?;

        info!(url = %redact(ws_url), "connected to RPC");

        let subscription = provider
            .subscribe_blocks()
            .await
            .context("subscribing to newHeads")?;
        let mut stream = subscription.into_stream();

        while let Some(block) = stream.next().await {
            let header = block.header();
            let number = header.number();
            let hash = header.hash();
            // `parent_hash` is a field on `alloy_rpc_types_eth::Header`, not a
            // trait method.
            let parent_hash = header.parent_hash;
            let timestamp_secs = header.timestamp();

            let block_timestamp = match Utc.timestamp_opt(timestamp_secs as i64, 0).single() {
                Some(t) => t,
                None => {
                    warn!(
                        block_number = number,
                        timestamp = timestamp_secs,
                        "block timestamp out of range; using now() as fallback"
                    );
                    Utc::now()
                }
            };

            // Any failure here (RPC error fetching logs, bus closed) bubbles
            // up to the retry loop, which will reconnect after a backoff.
            self.handle_new_head(&provider, number, hash, parent_hash, block_timestamp)
                .await?;
        }

        // Stream ended without an error — either the upstream closed the
        // socket, or our subscription was dropped server-side. Treat it as a
        // transient failure so the retry loop reconnects.
        Err(anyhow!("newHeads subscription stream ended"))
    }

    async fn handle_new_head(
        &mut self,
        provider: &AlloyProvider,
        block_number: u64,
        block_hash: B256,
        parent_hash: B256,
        block_timestamp: DateTime<Utc>,
    ) -> Result<()> {
        // Reorg detection. If our most recent canonical block isn't this
        // block's parent, walk back the ring buffer to find a common ancestor.
        let mut is_reorg_replacement = false;
        if let Some(&(last_number, last_hash)) = self.recent.back() {
            if last_hash != parent_hash {
                if let Some(common_ancestor) = self.find_common_ancestor(parent_hash) {
                    let from_block = last_number;
                    let to_block = common_ancestor;
                    warn!(
                        from_block,
                        to_block, "reorg detected; emitting rewind and resetting tail"
                    );
                    self.bus
                        .send(IngestionMessage::Rewind(RewindEvent {
                            chain_id: self.config.chain_id,
                            from_block,
                            to_block,
                        }))
                        .await
                        .map_err(|e| anyhow!("bus closed during rewind emit: {e}"))?;

                    // Trim ring buffer down to the common ancestor.
                    while self
                        .recent
                        .back()
                        .is_some_and(|(n, _)| *n > common_ancestor)
                    {
                        self.recent.pop_back();
                    }
                    is_reorg_replacement = true;
                } else {
                    // Deep reorg — common ancestor not in our buffer. Reset
                    // state rather than crash; the worst case is some
                    // duplicate decoded events on the next batch, which the
                    // DB writer's natural-key idempotency handles.
                    error!(
                        block_number,
                        last_known_tip = last_number,
                        "reorg deeper than ring buffer ({REORG_BUFFER_DEPTH} blocks); resetting state"
                    );
                    self.recent.clear();
                }
            }
        }

        let logs = provider
            .get_logs(&Filter::new().at_block_hash(block_hash))
            .await
            .with_context(|| format!("fetching logs for block {block_number} ({block_hash})"))?;

        let log_count = logs.len();
        let batch = RawBlockBatch {
            chain_id: self.config.chain_id,
            block_number,
            block_hash,
            parent_hash,
            block_timestamp,
            logs,
            is_reorg_replacement,
        };

        info!(
            block_number,
            hash = %short_hex(&block_hash),
            parent = %short_hex(&parent_hash),
            timestamp = %block_timestamp,
            logs = log_count,
            reorg_replacement = is_reorg_replacement,
            "new head"
        );

        self.bus
            .send(IngestionMessage::Batch(batch))
            .await
            .map_err(|e| anyhow!("bus closed during batch emit: {e}"))?;

        // Append to ring buffer; evict the oldest if at capacity.
        if self.recent.len() == REORG_BUFFER_DEPTH {
            self.recent.pop_front();
        }
        self.recent.push_back((block_number, block_hash));

        Ok(())
    }

    /// Walk the ring buffer back-to-front looking for a block whose hash
    /// matches the new head's `parent_hash`. The matching block's number is
    /// the new tip after the rewind.
    fn find_common_ancestor(&self, new_parent_hash: B256) -> Option<u64> {
        self.recent
            .iter()
            .rev()
            .find(|(_, hash)| *hash == new_parent_hash)
            .map(|(n, _)| *n)
    }
}

fn validate_ws_url(url: &str) -> Result<()> {
    if !(url.starts_with("ws://") || url.starts_with("wss://")) {
        return Err(anyhow!(
            "RPC URL must be ws:// or wss:// for live block streaming; got {url}"
        ));
    }
    Ok(())
}

/// Hide auth tokens in logged URLs. Keeps host visible for debugging.
fn redact(url: &str) -> String {
    if let Some(idx) = url.rfind('/') {
        if idx + 1 < url.len() && url.len() - idx > 16 {
            return format!("{}/<redacted>", &url[..idx]);
        }
    }
    url.to_string()
}

fn short_hex(hash: &B256) -> String {
    let bytes = hash.as_slice();
    format!(
        "0x{:02x}{:02x}..{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[bytes.len() - 2],
        bytes[bytes.len() - 1]
    )
}
