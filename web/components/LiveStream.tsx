'use client';

import type { Event } from '@axon/sdk';
import { useEffect, useRef, useState } from 'react';
import { getBrowserClient } from '../lib/sdk';
import { EventRow } from './EventRow';

const MAX_EVENTS = 50;

type StatusLabel = 'connecting' | 'live' | 'paused';

export type SubFilter =
  | { kind: 'contract'; contractAddress: string; eventName?: string }
  | { kind: 'address'; address: string };

interface Props {
  initialEvents: Event[];
  filters: SubFilter[];
  /** Header subtitle, e.g. "USDC · WETH". */
  sourceLabel?: string;
}

export function LiveStream({ initialEvents, filters, sourceLabel }: Props) {
  const [events, setEvents] = useState<Event[]>(initialEvents.slice(0, MAX_EVENTS));
  const [status, setStatus] = useState<StatusLabel>('connecting');
  const seenKeys = useRef(new Set(initialEvents.map(eventKey)));

  useEffect(() => {
    const client = getBrowserClient();
    setStatus('connecting');

    const handler = (ev: Event) => {
      const key = eventKey(ev);
      if (seenKeys.current.has(key)) return;
      seenKeys.current.add(key);
      setStatus('live');
      setEvents((prev) => {
        const next = [ev, ...prev];
        if (next.length > MAX_EVENTS) {
          for (const dropped of next.slice(MAX_EVENTS)) seenKeys.current.delete(eventKey(dropped));
          return next.slice(0, MAX_EVENTS);
        }
        return next;
      });
    };

    const subs = filters.map((f) =>
      f.kind === 'contract'
        ? client.events.subscribe(
            { contractAddress: f.contractAddress, eventName: f.eventName },
            handler,
          )
        : client.addresses.subscribe({ address: f.address }, handler),
    );

    return () => {
      setStatus('paused');
      void Promise.all(subs.map((s) => s.close()));
    };
  }, [filters]);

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
        {sourceLabel && <span className="font-mono text-xs text-neutral-500">{sourceLabel}</span>}
      </div>
      <ul className="divide-y divide-neutral-900">
        {events.length === 0 && (
          <li className="px-4 py-6 text-center text-sm text-neutral-500">
            Waiting for the next mainnet block…
          </li>
        )}
        {events.map((ev) => (
          <EventRow key={eventKey(ev)} event={ev} />
        ))}
      </ul>
    </div>
  );
}

function eventKey(e: Event): string {
  return `${e.blockNumber}:${e.logIndex}:${e.transactionHash}`;
}
