import type { Block, Event } from '@axon/sdk';
import { NotFoundError } from '@axon/sdk';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { EventList } from '../../../components/EventList';
import { relativeTime, shortAddress } from '../../../lib/format';
import { createServerClient } from '../../../lib/sdk';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface PageProps {
  params: { number: string };
}

export default async function BlockPage({ params }: PageProps) {
  const client = createServerClient();
  let block: Block;
  try {
    block = await client.blocks.get(params.number);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }

  const events = await fetchBlockEvents(client, block.number);

  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <h1 className="font-mono text-2xl font-semibold">Block #{block.number.toLocaleString()}</h1>
        <p className="font-mono text-xs text-neutral-500">{block.hash}</p>
      </header>

      <dl className="grid grid-cols-1 gap-x-8 gap-y-2 rounded border border-neutral-800 bg-neutral-950/40 p-4 font-mono text-xs sm:grid-cols-2">
        <DT label="Timestamp" value={`${block.timestamp} (${relativeTime(block.timestamp)})`} />
        <DT
          label="Parent"
          value={
            <Link
              href={`/block/${block.parentHash}`}
              className="text-neutral-300 hover:text-neutral-100"
            >
              {shortAddress(block.parentHash)}
            </Link>
          }
        />
        <DT label="Miner" value={block.miner ?? '—'} />
        <DT label="Gas used" value={block.gasUsed} />
        <DT label="Gas limit" value={block.gasLimit} />
        <DT label="Transactions" value={String(block.transactionCount)} />
      </dl>

      <EventList
        events={events}
        title={`Events in block #${block.number.toLocaleString()}`}
        emptyLabel="No decoded events in this block (yet — blocks beyond the indexer's range)."
      />
    </section>
  );
}

async function fetchBlockEvents(
  client: ReturnType<typeof createServerClient>,
  blockNumber: number,
): Promise<Event[]> {
  try {
    const page = await client.events.list({ blockNumber, limit: 500 });
    return page.data;
  } catch {
    return [];
  }
}

function DT({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-neutral-500">{label}</dt>
      <dd className="break-all text-neutral-200">{value}</dd>
    </div>
  );
}
