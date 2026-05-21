-- Axon Explorer — initial schema.
--
-- Creates the full v1 data layer described in docs/ARCHITECTURE.md §3.
-- Single transactional migration; either everything lands or nothing does.
--
-- TimescaleDB is required, not optional. The indexer also runs a runtime check
-- on startup and exits with code 1 if the extension is missing.
--
-- Note on retention: SQL migrations are static. We can't read `RETENTION_DAYS`
-- at apply time, so this migration creates retention policies with the default
-- value of 3 days. At every startup, the indexer reconciles the configured
-- value against the current policy and updates it if they differ. See
-- `src/main.rs` for the reconciliation logic.

CREATE EXTENSION IF NOT EXISTS timescaledb;

-- ---------------------------------------------------------------------------
-- Event status enum
--
-- v1 only ever writes 'confirmed'. The other values are reserved for v2:
--   pending   — mempool ingestion (v2 mempool feature)
--   dropped   — mempool tx evicted without confirmation
--   finalized — post-Merge finality (v2)
-- The enum exists from day one so v2 ships additively, not as a schema
-- migration.
CREATE TYPE event_status AS ENUM ('pending', 'confirmed', 'dropped', 'finalized');

-- ---------------------------------------------------------------------------
-- blocks
CREATE TABLE blocks (
  chain_id          INT          NOT NULL,
  block_number      BIGINT       NOT NULL,
  hash              BYTEA        NOT NULL,
  parent_hash       BYTEA        NOT NULL,
  "timestamp"       TIMESTAMPTZ  NOT NULL,
  miner             BYTEA,
  gas_used          BIGINT       NOT NULL,
  gas_limit         BIGINT       NOT NULL,
  transaction_count INT          NOT NULL,
  PRIMARY KEY (chain_id, block_number, "timestamp")
);

CREATE UNIQUE INDEX blocks_chain_hash_uq
  ON blocks (chain_id, hash, "timestamp");

SELECT create_hypertable('blocks', 'timestamp', if_not_exists => TRUE);

-- ---------------------------------------------------------------------------
-- transactions
CREATE TABLE transactions (
  chain_id          INT          NOT NULL,
  hash              BYTEA        NOT NULL,
  block_number      BIGINT       NOT NULL,
  block_timestamp   TIMESTAMPTZ  NOT NULL,
  transaction_index INT          NOT NULL,
  from_address      BYTEA        NOT NULL,
  to_address        BYTEA,
  value             NUMERIC(78, 0) NOT NULL,
  gas               BIGINT       NOT NULL,
  gas_price         NUMERIC(78, 0),
  gas_used          BIGINT,
  status            SMALLINT,
  nonce             BIGINT       NOT NULL,
  input             BYTEA        NOT NULL,
  PRIMARY KEY (chain_id, hash, block_timestamp)
);

CREATE INDEX transactions_by_block
  ON transactions (chain_id, block_number, transaction_index);
CREATE INDEX transactions_by_from
  ON transactions (chain_id, from_address, block_timestamp DESC);
CREATE INDEX transactions_by_to
  ON transactions (chain_id, to_address, block_timestamp DESC);

SELECT create_hypertable('transactions', 'block_timestamp', if_not_exists => TRUE);

-- ---------------------------------------------------------------------------
-- events  (the central table)
--
-- Schema per docs/ARCHITECTURE.md §3.2.
CREATE TABLE events (
  chain_id          INT          NOT NULL,
  block_number      BIGINT       NOT NULL,
  block_timestamp   TIMESTAMPTZ  NOT NULL,
  transaction_hash  BYTEA        NOT NULL,
  transaction_index INT          NOT NULL,
  log_index         INT          NOT NULL,
  contract_address  BYTEA        NOT NULL,
  event_signature   BYTEA,
  event_name        TEXT,
  decoded_params    JSONB,
  raw_topics        BYTEA[]      NOT NULL,
  raw_data          BYTEA        NOT NULL,
  status            event_status NOT NULL DEFAULT 'confirmed',
  decode_confidence SMALLINT     NOT NULL,
  PRIMARY KEY (chain_id, block_number, transaction_index, log_index, block_timestamp)
);

CREATE INDEX events_by_contract
  ON events (contract_address, block_timestamp DESC);
CREATE INDEX events_by_address
  ON events (chain_id, block_timestamp DESC)
  WHERE event_name IN ('Transfer', 'Approval');
CREATE INDEX events_by_signature
  ON events (event_signature, block_timestamp DESC);

SELECT create_hypertable('events', 'block_timestamp', if_not_exists => TRUE);

-- ---------------------------------------------------------------------------
-- contracts
--
-- `storage_layout` is captured at verification time and stored from v1 even
-- though v1 doesn't query it. Removing it would break v2 replay.
CREATE TABLE contracts (
  chain_id         INT          NOT NULL,
  address          BYTEA        NOT NULL,
  bytecode_hash    BYTEA,
  abi              JSONB,
  source_code      TEXT,
  compiler_version TEXT,
  storage_layout   JSONB,
  verified_at      TIMESTAMPTZ,
  PRIMARY KEY (chain_id, address)
);

CREATE INDEX contracts_by_verified_at
  ON contracts (verified_at DESC)
  WHERE verified_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- addresses
CREATE TABLE addresses (
  chain_id       INT          NOT NULL,
  address        BYTEA        NOT NULL,
  label          TEXT,
  ens_name       TEXT,
  classification TEXT,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY (chain_id, address)
);

CREATE INDEX addresses_by_ens
  ON addresses (ens_name)
  WHERE ens_name IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Retention policies
--
-- These start at 3 days; the indexer reconciles against RETENTION_DAYS at
-- startup. If RETENTION_DAYS=0, the indexer removes these policies.
SELECT add_retention_policy('events',       INTERVAL '3 days', if_not_exists => TRUE);
SELECT add_retention_policy('transactions', INTERVAL '3 days', if_not_exists => TRUE);
SELECT add_retention_policy('blocks',       INTERVAL '3 days', if_not_exists => TRUE);
