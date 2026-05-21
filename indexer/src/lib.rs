//! Axon Explorer indexer library.
//!
//! Task modules are wired together by `main.rs`. See `docs/ARCHITECTURE.md` §2
//! for the indexer's concurrency model and the role of each task.

pub mod backfill_worker;
pub mod block_follower;
pub mod db_writer;
pub mod decoded_bus;
pub mod env;
pub mod event_decoder;
pub mod fanout_publisher;
pub mod ingestion_bus;
pub mod retention;
pub mod seed;
