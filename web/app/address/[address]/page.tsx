import type { Address as AddressSummary, Event } from '@axon/sdk';
import { NotFoundError } from '@axon/sdk';
import { notFound } from 'next/navigation';
import { LiveStream } from '../../../components/LiveStream';
import { relativeTime } from '../../../lib/format';
import { createServerClient } from '../../../lib/sdk';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface PageProps {
  params: { address: string };
}

export default async function AddressPage({ params }: PageProps) {
  const address = params.address.toLowerCase();
  const client = createServerClient();

  let summary: AddressSummary;
  try {
    summary = await client.addresses.get(address);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }

  const [recentEvents] = await Promise.all([fetchRecentEvents(client, address)]);

  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <h1 className="font-mono text-xl font-semibold">Address</h1>
        <p className="break-all font-mono text-xs text-neutral-500">{summary.address}</p>
      </header>

      <dl className="grid grid-cols-1 gap-x-8 gap-y-2 rounded border border-neutral-800 bg-neutral-950/40 p-4 font-mono text-xs sm:grid-cols-2">
        <DT label="Kind" value={summary.isContract ? 'contract' : 'externally owned account'} />
        <DT label="Events seen" value={summary.eventCount.toLocaleString()} />
        <DT
          label="First seen"
          value={
            summary.firstSeenAt
              ? `${summary.firstSeenAt} (${relativeTime(summary.firstSeenAt)})`
              : '—'
          }
        />
        <DT
          label="Last active"
          value={
            summary.latestEventAt
              ? `${summary.latestEventAt} (${relativeTime(summary.latestEventAt)})`
              : '—'
          }
        />
        <DT label="ENS" value={summary.ensName ?? '—'} />
        <DT label="Label" value={summary.label ?? '—'} />
      </dl>

      <LiveStream
        initialEvents={recentEvents}
        filters={[{ kind: 'address', address: summary.address }]}
        sourceLabel="this address"
      />
    </section>
  );
}

async function fetchRecentEvents(
  client: ReturnType<typeof createServerClient>,
  address: string,
): Promise<Event[]> {
  try {
    const page = await client.addresses.events(address, { limit: 30 });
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
