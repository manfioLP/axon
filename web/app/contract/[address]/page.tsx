import type { Contract, Event } from '@axon/sdk';
import { NotFoundError } from '@axon/sdk';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { LiveStream } from '../../../components/LiveStream';
import { relativeTime } from '../../../lib/format';
import { createServerClient } from '../../../lib/sdk';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface PageProps {
  params: { address: string };
}

export default async function ContractPage({ params }: PageProps) {
  const address = params.address.toLowerCase();
  const client = createServerClient();

  let contract: Contract;
  try {
    contract = await client.contracts.get(address);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }

  const recentEvents = await fetchContractEvents(client, address);
  const abi = Array.isArray(contract.abi) ? contract.abi : null;

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="space-y-2">
          <h1 className="font-mono text-xl font-semibold">Contract</h1>
          <p className="break-all font-mono text-xs text-neutral-500">{contract.address}</p>
        </div>
        <Link
          href={`/contract/${contract.address}/verify`}
          className="rounded border border-neutral-700 px-3 py-1 font-mono text-xs text-neutral-300 hover:border-neutral-500 hover:text-neutral-100"
        >
          {contract.verifiedAt ? 're-verify' : 'verify →'}
        </Link>
      </header>

      <dl className="grid grid-cols-1 gap-x-8 gap-y-2 rounded border border-neutral-800 bg-neutral-950/40 p-4 font-mono text-xs sm:grid-cols-2">
        <DT
          label="Verified"
          value={contract.verifiedAt ? `yes — ${relativeTime(contract.verifiedAt)}` : 'no'}
        />
        <DT label="Compiler" value={contract.compilerVersion ?? '—'} />
        <DT label="ABI entries" value={abi ? String(abi.length) : '—'} />
        <DT label="Storage layout" value={contract.storageLayout ? 'present' : '—'} />
      </dl>

      {abi && abi.length > 0 && <AbiPreview abi={abi} />}

      <LiveStream
        initialEvents={recentEvents}
        filters={[{ kind: 'contract', contractAddress: contract.address }]}
        sourceLabel={contract.address}
      />
    </section>
  );
}

async function fetchContractEvents(
  client: ReturnType<typeof createServerClient>,
  address: string,
): Promise<Event[]> {
  try {
    const page = await client.contracts.events(address, { limit: 30 });
    return page.data;
  } catch {
    return [];
  }
}

interface AbiEntry {
  type?: string;
  name?: string;
  inputs?: unknown[];
}

function AbiPreview({ abi }: { abi: unknown[] }) {
  const events = (abi as AbiEntry[]).filter((e) => e?.type === 'event');
  if (events.length === 0) return null;
  return (
    <div className="rounded border border-neutral-800 bg-neutral-950/40">
      <div className="border-b border-neutral-800 px-4 py-3">
        <h2 className="font-mono text-sm font-semibold tracking-tight">ABI events</h2>
      </div>
      <ul className="divide-y divide-neutral-900">
        {events.map((e, i) => (
          <li key={`${e.name ?? 'unnamed'}-${i}`} className="px-4 py-2 font-mono text-xs">
            <span className="text-emerald-400">{e.name ?? 'anonymous'}</span>
            <span className="text-neutral-500">
              ({Array.isArray(e.inputs) ? e.inputs.length : 0} args)
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DT({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-neutral-500">{label}</dt>
      <dd className="break-all text-neutral-200">{value}</dd>
    </div>
  );
}
