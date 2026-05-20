// TODO: implement
//
// Consumes from the ingestion bus, batches inserts, writes to Postgres.
// Idempotent on `(chain_id, block_number, transaction_index, log_index)`.
// `COPY`-style bulk inserts for backfill; `INSERT ... ON CONFLICT` for live.
