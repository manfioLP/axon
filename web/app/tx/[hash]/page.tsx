interface PageProps {
  params: { hash: string };
}

export default function TransactionPage({ params }: PageProps) {
  return (
    <section className="space-y-4">
      <h1 className="font-mono text-2xl font-semibold">Transaction</h1>
      <p className="font-mono text-sm text-neutral-400">{params.hash}</p>
      <p className="text-neutral-400">TODO: decoded calls and events.</p>
    </section>
  );
}
