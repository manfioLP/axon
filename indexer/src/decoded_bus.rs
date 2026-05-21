//! Decoded-side bus.
//!
//! The event decoder consumes from the raw `RawBus` (see `ingestion_bus.rs`)
//! and emits one message per processed block on this bus. Downstream of the
//! decoded bus are the DB writer and (later) the fan-out publisher.
//!
//! `Rewind` messages are passed through from the raw side unchanged so the
//! reorg signal reaches downstream consumers verbatim.

use chrono::{DateTime, Utc};
use tokio::sync::mpsc;

use crate::event_decoder::DecodedEvent;
use crate::ingestion_bus::{BusError, RewindEvent};

const DEFAULT_CAPACITY: usize = 4096;

#[derive(Debug, Clone)]
pub struct DecodedBlockBatch {
    pub chain_id: u64,
    pub block_number: u64,
    pub block_hash: alloy::primitives::B256,
    pub block_timestamp: DateTime<Utc>,
    pub events: Vec<DecodedEvent>,
    pub is_reorg_replacement: bool,
}

#[derive(Debug, Clone)]
pub enum DecodedMessage {
    Batch(DecodedBlockBatch),
    Rewind(RewindEvent),
}

#[derive(Debug, Clone)]
pub struct DecodedBus {
    tx: mpsc::Sender<DecodedMessage>,
}

#[derive(Debug)]
pub struct DecodedBusReceiver {
    rx: mpsc::Receiver<DecodedMessage>,
}

impl DecodedBus {
    pub fn new() -> (Self, DecodedBusReceiver) {
        Self::with_capacity(DEFAULT_CAPACITY)
    }

    pub fn with_capacity(capacity: usize) -> (Self, DecodedBusReceiver) {
        let (tx, rx) = mpsc::channel(capacity);
        (Self { tx }, DecodedBusReceiver { rx })
    }

    pub async fn send(&self, message: DecodedMessage) -> Result<(), BusError> {
        self.tx.send(message).await.map_err(|_| BusError::Closed)
    }

    /// Non-blocking send. Returns the message back on failure so the caller
    /// can decide whether to drop it or surface the backpressure.
    pub fn try_send(
        &self,
        message: DecodedMessage,
    ) -> Result<(), mpsc::error::TrySendError<DecodedMessage>> {
        self.tx.try_send(message)
    }
}

impl DecodedBusReceiver {
    pub async fn recv(&mut self) -> Option<DecodedMessage> {
        self.rx.recv().await
    }
}
