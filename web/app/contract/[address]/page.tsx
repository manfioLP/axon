interface PageProps {
  params: { address: string };
}

export default function ContractPage({ params }: PageProps) {
  return (
    <section className="space-y-4">
      <h1 className="font-mono text-2xl font-semibold">Contract</h1>
      <p className="font-mono text-sm text-neutral-400">{params.address}</p>
      <p className="text-neutral-400">
        TODO: verified source, ABI explorer, live event feed.
      </p>
    </section>
  );
}
