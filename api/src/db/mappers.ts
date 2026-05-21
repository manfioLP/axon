// Row mappers: Postgres rows → API response shapes.
//
// pg returns BYTEA as `Buffer`, BIGINT/NUMERIC as `string`, TIMESTAMPTZ as
// `Date`, and JSONB as parsed JSON. We normalize all of that here so route
// handlers stay free of type conversion noise.

import type { AddressSummary } from '../schemas/address.js';
import type { Block } from '../schemas/block.js';
import type { Contract } from '../schemas/contract.js';
import type { Event } from '../schemas/event.js';
import type { Transaction } from '../schemas/transaction.js';

function bytesToHex(value: unknown): string {
  if (Buffer.isBuffer(value)) return `0x${value.toString('hex')}`;
  if (typeof value === 'string' && value.startsWith('\\x')) return `0x${value.slice(2)}`;
  if (typeof value === 'string') return value;
  throw new TypeError('expected bytea / hex value');
}

function bytesToHexNullable(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return bytesToHex(value);
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  throw new TypeError('expected timestamptz value');
}

function toIsoNullable(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value);
  if (typeof value === 'bigint') return Number(value);
  throw new TypeError('expected numeric value');
}

function toBigintString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || value === undefined) return '0';
  throw new TypeError(`expected bigint-as-string value, got ${typeof value}`);
}

function toBigintStringNullable(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return toBigintString(value);
}

// ---------------------------------------------------------------------------
// Event

export interface EventRow {
  chain_id: number;
  block_number: string | number;
  block_timestamp: Date | string;
  transaction_hash: Buffer | string;
  transaction_index: number;
  log_index: number;
  contract_address: Buffer | string;
  event_signature: Buffer | string | null;
  event_name: string | null;
  decoded_params: Record<string, unknown> | null;
  status: 'pending' | 'confirmed' | 'dropped' | 'finalized';
  decode_confidence: number;
}

export function mapEventRow(row: EventRow): Event {
  return {
    chainId: toNumber(row.chain_id),
    blockNumber: toNumber(row.block_number),
    blockTimestamp: toIso(row.block_timestamp),
    transactionHash: bytesToHex(row.transaction_hash),
    transactionIndex: row.transaction_index,
    logIndex: row.log_index,
    contractAddress: bytesToHex(row.contract_address),
    eventSignature: bytesToHexNullable(row.event_signature),
    eventName: row.event_name,
    params: row.decoded_params,
    status: row.status,
    // decode_confidence is SMALLINT 0/50/100 in the schema; coerce to the literal union.
    decodeConfidence: (row.decode_confidence === 100
      ? 100
      : row.decode_confidence === 50
        ? 50
        : 0) as Event['decodeConfidence'],
  };
}

// ---------------------------------------------------------------------------
// Block

export interface BlockRow {
  chain_id: number;
  block_number: string | number;
  hash: Buffer | string;
  parent_hash: Buffer | string;
  timestamp: Date | string;
  miner: Buffer | string | null;
  gas_used: string | number;
  gas_limit: string | number;
  transaction_count: number;
}

export function mapBlockRow(row: BlockRow): Block {
  return {
    chainId: toNumber(row.chain_id),
    number: toNumber(row.block_number),
    hash: bytesToHex(row.hash),
    parentHash: bytesToHex(row.parent_hash),
    timestamp: toIso(row.timestamp),
    miner: bytesToHexNullable(row.miner),
    gasUsed: toBigintString(row.gas_used),
    gasLimit: toBigintString(row.gas_limit),
    transactionCount: row.transaction_count,
  };
}

// ---------------------------------------------------------------------------
// Transaction

export interface TransactionRow {
  chain_id: number;
  hash: Buffer | string;
  block_number: string | number;
  block_timestamp: Date | string;
  transaction_index: number;
  from_address: Buffer | string;
  to_address: Buffer | string | null;
  value: string;
  gas: string | number;
  gas_price: string | null;
  gas_used: string | null;
  status: number | null;
  nonce: string | number;
  input: Buffer | string;
}

export function mapTransactionRow(row: TransactionRow): Transaction {
  return {
    chainId: toNumber(row.chain_id),
    hash: bytesToHex(row.hash),
    blockNumber: toNumber(row.block_number),
    blockTimestamp: toIso(row.block_timestamp),
    transactionIndex: row.transaction_index,
    from: bytesToHex(row.from_address),
    to: bytesToHexNullable(row.to_address),
    value: toBigintString(row.value),
    gas: toBigintString(row.gas),
    gasPrice: toBigintStringNullable(row.gas_price),
    gasUsed: toBigintStringNullable(row.gas_used),
    // The schema stores tx status as SMALLINT (0 = revert, 1 = success). v1
    // doesn't expose receipt status separately — we always report
    // `confirmed` here. Pending/dropped/finalized are v2.
    status: 'confirmed',
    nonce: toNumber(row.nonce),
    input: bytesToHex(row.input),
  };
}

// ---------------------------------------------------------------------------
// Contract

export interface ContractRow {
  chain_id: number;
  address: Buffer | string;
  bytecode_hash: Buffer | string | null;
  abi: unknown | null;
  source_code: string | null;
  compiler_version: string | null;
  storage_layout: unknown | null;
  verified_at: Date | string | null;
}

export function mapContractRow(row: ContractRow): Contract {
  return {
    chainId: toNumber(row.chain_id),
    address: bytesToHex(row.address),
    bytecodeHash: bytesToHexNullable(row.bytecode_hash),
    abi: row.abi,
    sourceCode: row.source_code,
    compilerVersion: row.compiler_version,
    storageLayout: row.storage_layout,
    verifiedAt: toIsoNullable(row.verified_at),
  };
}

// ---------------------------------------------------------------------------
// Address summary (built via aggregate query, not a stored row)

export interface AddressSummaryRow {
  chain_id: number;
  address: Buffer | string;
  ens_name: string | null;
  label: string | null;
  classification: string | null;
  is_contract: boolean;
  event_count: string | number;
  latest_event_at: Date | string | null;
  first_seen_at: Date | string | null;
}

export function mapAddressSummary(row: AddressSummaryRow): AddressSummary {
  return {
    chainId: toNumber(row.chain_id),
    address: bytesToHex(row.address),
    ensName: row.ens_name,
    label: row.label,
    classification: row.classification,
    isContract: row.is_contract,
    eventCount: toNumber(row.event_count),
    latestEventAt: toIsoNullable(row.latest_event_at),
    firstSeenAt: toIsoNullable(row.first_seen_at),
  };
}
