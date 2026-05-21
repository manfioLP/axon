//! In-process ingestion bus.
//!
//! All decoded events in the indexer flow through this bus. v1 has one source
//! (the block follower) and one consumer (a temporary log printer; later
//! replaced by the DB writer and fan-out publisher). v2 adds a mempool source
//! without restructuring downstream consumers. See `docs/ARCHITECTURE.md` §2.1.
//!
//! This module is intentionally minimal. It's a typed wrapper around a bounded
//! `tokio::sync::mpsc` channel so callers don't reach into the channel type
//! directly. Backpressure is enforced by the bounded capacity.

use alloy::primitives::B256;
use alloy::rpc::types::Log;
use chrono::{DateTime, Utc};
use tokio::sync::mpsc;

/// Default channel capacity. Chosen so a brief stall in a downstream consumer
/// doesn't immediately stall the producer. ~16 blocks of mainnet at ~250 logs
/// each is plenty for steady state; the producer will block (apply
/// backpressure) if the consumer falls further behind.
const DEFAULT_CAPACITY: usize = 4096;

/// A batch of raw logs for a single block.
///
/// The block follower emits one of these per new head (or one per replaced
/// block during a reorg). Downstream the event decoder turns the raw `Log`s
/// into typed events.
#[derive(Debug, Clone)]
pub struct RawBlockBatch {
    pub chain_id: u64,
    pub block_number: u64,
    pub block_hash: B256,
    pub parent_hash: B256,
    pub block_timestamp: DateTime<Utc>,
    pub logs: Vec<Log>,
    /// True when this batch is replacing a previously-emitted block at the same
    /// height during a reorg. Consumers may use this to distinguish first-write
    /// vs. overwrite. v1 consumers can ignore it; the natural-key idempotency
    /// in the DB writer makes overwrite safe anyway.
    pub is_reorg_replacement: bool,
}

/// Signal that the canonical chain has rewound. Consumers should drop or
/// invalidate any state for blocks in `(to_block, from_block]` — i.e. the new
/// tip is `to_block`; everything above it on the old chain is gone.
#[derive(Debug, Clone, Copy)]
pub struct RewindEvent {
    pub chain_id: u64,
    pub from_block: u64,
    pub to_block: u64,
}

/// One message on the bus. The variant set is closed in v1; v2 mempool will
/// add a `Pending` variant alongside these.
#[derive(Debug, Clone)]
pub enum IngestionMessage {
    Batch(RawBlockBatch),
    Rewind(RewindEvent),
}

/// Producer handle. Cheap to clone; dropping all senders closes the receiver
/// (used by graceful shutdown).
#[derive(Debug, Clone)]
pub struct RawBus {
    tx: mpsc::Sender<IngestionMessage>,
}

/// Consumer handle. Wraps the matching `Receiver`. There is exactly one of
/// these per bus in v1; if/when we add a second consumer we'll introduce a
/// fan-out wrapper here (per `docs/ARCHITECTURE.md` §2.1 — one channel per
/// downstream consumer so backpressure is independent).
#[derive(Debug)]
pub struct RawBusReceiver {
    rx: mpsc::Receiver<IngestionMessage>,
}

impl RawBus {
    /// Create a new bus with the default capacity. Returns the sender (`RawBus`)
    /// and the matching receiver wrapper (`RawBusReceiver`).
    pub fn new() -> (Self, RawBusReceiver) {
        Self::with_capacity(DEFAULT_CAPACITY)
    }

    pub fn with_capacity(capacity: usize) -> (Self, RawBusReceiver) {
        let (tx, rx) = mpsc::channel(capacity);
        (Self { tx }, RawBusReceiver { rx })
    }

    /// Send a message. Awaits if the channel is full (backpressure).
    pub async fn send(&self, message: IngestionMessage) -> Result<(), BusError> {
        self.tx.send(message).await.map_err(|_| BusError::Closed)
    }
}

impl RawBusReceiver {
    pub async fn recv(&mut self) -> Option<IngestionMessage> {
        self.rx.recv().await
    }
}

#[derive(Debug, thiserror::Error)]
pub enum BusError {
    #[error("ingestion bus receiver closed")]
    Closed,
}
