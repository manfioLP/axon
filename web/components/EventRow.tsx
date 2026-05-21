import type { Event } from '@axon/sdk';
import Link from 'next/link';
import { relativeTime, shortAddress, shortHash } from '../lib/format';

export function EventRow({ event }: { event: Event }) {
  const params = stringifyParams(event.params);
  return (
    <li className="grid grid-cols-[auto_1fr] gap-x-4 px-4 py-2 font-mono text-xs">
      <div className="text-neutral-500">
        <Link href={`/block/${event.blockNumber}`} className="hover:text-neutral-100">
          #{event.blockNumber.toLocaleString()}
        </Link>
        <div className="text-neutral-600">{relativeTime(event.blockTimestamp)}</div>
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-emerald-400">{event.eventName ?? '(undecoded)'}</span>
          <Link
            href={`/contract/${event.contractAddress}`}
            className="text-neutral-400 hover:text-neutral-100"
          >
            {shortAddress(event.contractAddress)}
          </Link>
          <Link
            href={`/tx/${event.transactionHash}`}
            className="text-neutral-600 hover:text-neutral-400"
          >
            {shortHash(event.transactionHash)}
          </Link>
        </div>
        {params && (
          <div className="truncate text-neutral-500" title={params}>
            {params}
          </div>
        )}
      </div>
    </li>
  );
}

function stringifyParams(params: Record<string, unknown> | null): string {
  if (!params) return '';
  const entries = Object.entries(params).slice(0, 4);
  return entries.map(([k, v]) => `${k}=${formatValue(v)}`).join(' · ');
}

function formatValue(v: unknown): string {
  if (typeof v === 'string') {
    if (/^0x[0-9a-fA-F]{40}$/.test(v)) return shortAddress(v);
    if (v.length > 24) return `${v.slice(0, 12)}…`;
    return v;
  }
  if (Array.isArray(v)) return `[${v.length}]`;
  if (v && typeof v === 'object') return '{…}';
  return String(v);
}
