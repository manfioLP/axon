'use client';

import type { Event } from '@axon/sdk';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { relativeTime, shortAddress, shortHash } from '../lib/format';
import { HOME_FEED_CONTRACTS, getBrowserClient } from '../lib/sdk';

const MAX_EVENTS = 50;

type StatusLabel = 'connecting' | 'live' | 'paused';

export function LiveStream({ initialEvents }: { initialEvents: Event[] }) {
  const [events, setEvents] = useState<Event[]>(initialEvents.slice(0, MAX_EVENTS));
  const [status, setStatus] = useState<StatusLabel>('connecting');
  const seenKeys = useRef(
    new Set(initialEvents.map((e) => `${e.blockNumber}:${e.logIndex}:${e.transactionHash}`)),
  );

  useEffect(() => {
    const client = getBrowserClient();
    setStatus('connecting');

    const handler = (ev: Event) => {
      const key = `${ev.blockNumber}:${ev.logIndex}:${ev.transactionHash}`;
      if (seenKeys.current.has(key)) return;
      seenKeys.current.add(key);
      setStatus('live');
      setEvents((prev) => {
        const next = [ev, ...prev];
        if (next.length > MAX_EVENTS) {
          for (const dropped of next.slice(MAX_EVENTS)) {
            seenKeys.current.delete(
              `${dropped.blockNumber}:${dropped.logIndex}:${dropped.transactionHash}`,
            );
          }
          return next.slice(0, MAX_EVENTS);
        }
        return next;
      });
    };

    const subs = HOME_FEED_CONTRACTS.map(({ address }) =>
      client.events.subscribe({ contractAddress: address }, handler),
    );

    return () => {
      setStatus('paused');
      void Promise.all(subs.map((s) => s.close()));
    };
  }, []);

  return (
    <div className="rounded border border-neutral-800 bg-neutral-950/40">
      <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
        <div className="flex items-center gap-3">
          <h2 className="font-mono text-sm font-semibold tracking-tight">Live events</h2>
          <span
            className={`inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 font-mono text-xs ${
              status === 'live'
                ? 'bg-emerald-950 text-emerald-300'
                : status === 'connecting'
                  ? 'bg-amber-950 text-amber-300'
                  : 'bg-neutral-900 text-neutral-400'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                status === 'live'
                  ? 'animate-pulse bg-emerald-400'
                  : status === 'connecting'
                    ? 'bg-amber-400'
                    : 'bg-neutral-500'
              }`}
            />
            {status}
          </span>
        </div>
        <span className="font-mono text-xs text-neutral-500">
          {HOME_FEED_CONTRACTS.map((c) => c.label).join(' · ')}
        </span>
      </div>
      <ul className="divide-y divide-neutral-900">
        {events.length === 0 && (
          <li className="px-4 py-6 text-center text-sm text-neutral-500">
            Waiting for the next mainnet block…
          </li>
        )}
        {events.map((ev) => (
          <EventRow key={`${ev.blockNumber}:${ev.logIndex}:${ev.transactionHash}`} event={ev} />
        ))}
      </ul>
    </div>
  );
}

function EventRow({ event }: { event: Event }) {
  const params = useMemo(() => stringifyParams(event.params), [event.params]);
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
