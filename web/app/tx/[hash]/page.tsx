import type { Event, Transaction } from '@axon/sdk';
import { NotFoundError } from '@axon/sdk';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { EventList } from '../../../components/EventList';
import { relativeTime } from '../../../lib/format';
import { createServerClient } from '../../../lib/sdk';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface PageProps {
  params: { hash: string };
}

export default async function TransactionPage({ params }: PageProps) {
  const client = createServerClient();
  let tx: Transaction | null = null;
  try {
    tx = await client.transactions.get(params.hash);
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err;
    // Fall through — the indexer doesn't persist transactions yet (deferred
    // per SCAFFOLD_NOTES.md from the indexer's db_writer prompt). We still
    // render the page from the events table if any event references this
    // transaction hash.
  }

  const txHash = (tx?.hash ?? params.hash).toLowerCase();
  const events = await fetchTxEvents(client, txHash);

  if (!tx && events.length === 0) {
    notFound();
  }

  const blockNumber = tx?.blockNumber ?? events[0]?.blockNumber;

  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <h1 className="font-mono text-xl font-semibold">Transaction</h1>
        <p className="break-all font-mono text-xs text-neutral-500">{txHash}</p>
      </header>

      {tx ? (
        <dl className="grid grid-cols-1 gap-x-8 gap-y-2 rounded border border-neutral-800 bg-neutral-950/40 p-4 font-mono text-xs sm:grid-cols-2">
          <DT
            label="Block"
            value={
              <Link
                href={`/block/${tx.blockNumber}`}
                className="text-neutral-300 hover:text-neutral-100"
              >
                #{tx.blockNumber.toLocaleString()}
              </Link>
            }
          />
          <DT label="Position" value={String(tx.transactionIndex)} />
          <DT
            label="Timestamp"
            value={`${tx.blockTimestamp} (${relativeTime(tx.blockTimestamp)})`}
          />
          <DT label="Status" value={tx.status} />
          <DT
            label="From"
            value={
              <Link
                href={`/address/${tx.from}`}
                className="text-neutral-300 hover:text-neutral-100"
              >
                {tx.from}
              </Link>
            }
          />
          <DT
            label="To"
            value={
              tx.to ? (
                <Link
                  href={`/address/${tx.to}`}
                  className="text-neutral-300 hover:text-neutral-100"
                >
                  {tx.to}
                </Link>
              ) : (
                <span className="text-neutral-500">(contract creation)</span>
              )
            }
          />
          <DT label="Value (wei)" value={tx.value} />
          <DT label="Gas / used" value={`${tx.gas} / ${tx.gasUsed ?? '—'}`} />
          <DT label="Gas price" value={tx.gasPrice ?? '—'} />
          <DT label="Nonce" value={String(tx.nonce)} />
          <DT
            label="Input"
            value={
              tx.input.length > 18
                ? `${tx.input.slice(0, 18)}… (${tx.input.length / 2 - 1} bytes)`
                : tx.input
            }
          />
        </dl>
      ) : (
        <div className="rounded border border-neutral-800 bg-neutral-950/40 p-4 font-mono text-xs text-neutral-400">
          Transaction-level metadata isn't indexed yet (deferred from the v1 indexer build). Showing
          emitted events only.{' '}
          {blockNumber && (
            <Link
              href={`/block/${blockNumber}`}
              className="text-neutral-200 hover:text-neutral-100"
            >
              View block #{blockNumber.toLocaleString()}.
            </Link>
          )}
        </div>
      )}

      <EventList
        events={events}
        title="Emitted events"
        emptyLabel="No decoded events in this transaction."
      />
    </section>
  );
}

async function fetchTxEvents(
  client: ReturnType<typeof createServerClient>,
  txHash: string,
): Promise<Event[]> {
  try {
    const page = await client.events.list({ transactionHash: txHash, limit: 500 });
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
