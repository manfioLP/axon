import type { Event } from '@axon/sdk';
import { EventRow } from './EventRow';

export function EventList({
  events,
  title,
  emptyLabel,
}: {
  events: Event[];
  title: string;
  emptyLabel?: string;
}) {
  return (
    <div className="rounded border border-neutral-800 bg-neutral-950/40">
      <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
        <h2 className="font-mono text-sm font-semibold tracking-tight">{title}</h2>
        <span className="font-mono text-xs text-neutral-500">{events.length} events</span>
      </div>
      <ul className="divide-y divide-neutral-900">
        {events.length === 0 && (
          <li className="px-4 py-6 text-center text-sm text-neutral-500">
            {emptyLabel ?? 'No events.'}
          </li>
        )}
        {events.map((ev) => (
          <EventRow key={`${ev.blockNumber}:${ev.logIndex}:${ev.transactionHash}`} event={ev} />
        ))}
      </ul>
    </div>
  );
}
