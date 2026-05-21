import type { Contract } from '@axon/sdk';
import { NotFoundError } from '@axon/sdk';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { VerifyForm } from '../../../../components/VerifyForm';
import { createServerClient } from '../../../../lib/sdk';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface PageProps {
  params: { address: string };
}

export default async function VerifyPage({ params }: PageProps) {
  const address = params.address.toLowerCase();
  const client = createServerClient();

  let contract: Contract | null = null;
  try {
    contract = await client.contracts.get(address);
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err;
  }

  if (!contract) {
    // Verification for an unknown contract is fine — the verify endpoint
    // upserts. But if we want the back link to make sense, only allow
    // verification for addresses we've at least seen events for. For v1
    // we accept all addresses to avoid an extra round-trip.
  }

  return (
    <section className="space-y-6">
      <header className="space-y-2">
        <h1 className="font-mono text-xl font-semibold">Verify contract</h1>
        <p className="break-all font-mono text-xs text-neutral-500">{address}</p>
        <p className="text-sm text-neutral-400">
          Attach an ABI so the indexer decodes future events from this contract.{' '}
          <Link href={`/contract/${address}`} className="text-neutral-200 hover:text-neutral-100">
            ← back to contract
          </Link>
        </p>
      </header>

      <VerifyForm address={address} />

      {contract?.verifiedAt && (
        <div className="rounded border border-emerald-900 bg-emerald-950/30 p-4 font-mono text-xs text-emerald-200">
          This contract was already verified at {contract.verifiedAt}. Submitting again will replace
          the stored ABI.
        </div>
      )}
    </section>
  );
}
