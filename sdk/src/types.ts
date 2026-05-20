export type EventStatus = 'confirmed' | 'pending' | 'dropped' | 'finalized';

export type TransactionStatus = 'confirmed' | 'pending' | 'dropped' | 'finalized';

export type DecodeConfidence = 100 | 50 | 0;

export interface Event {
  chainId: number;
  blockNumber: number;
  blockTimestamp: string;
  transactionHash: string;
  logIndex: number;
  contractAddress: string;
  eventName: string | null;
  params: Record<string, unknown>;
  status: EventStatus;
  decodeConfidence: DecodeConfidence;
}

export interface Transaction {
  chainId: number;
  hash: string;
  blockNumber: number;
  blockTimestamp: string;
  transactionIndex: number;
  from: string;
  to: string | null;
  value: string;
  gasUsed: string;
  gasPrice: string;
  status: TransactionStatus;
  input: string;
}

export interface Address {
  chainId: number;
  address: string;
  ensName: string | null;
  label: string | null;
  isContract: boolean;
}

export interface Contract {
  chainId: number;
  address: string;
  bytecodeHash: string | null;
  abi: unknown | null;
  sourceCode: string | null;
  compilerVersion: string | null;
  storageLayout: unknown | null;
  verifiedAt: string | null;
}

export interface PendingTransaction {
  chainId: number;
  hash: string;
  from: string;
  to: string | null;
  value: string;
  gasPrice: string;
  input: string;
  seenAt: string;
  status: TransactionStatus;
}

export interface HistoricalState {
  chainId: number;
  address: string;
  atBlock: number;
  slots: Record<string, string>;
  decoded: Record<string, unknown> | null;
}

export interface PaginatedResult<T> {
  data: T[];
  nextCursor: string | null;
}
