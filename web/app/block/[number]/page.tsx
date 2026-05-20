interface PageProps {
  params: { number: string };
}

export default function BlockPage({ params }: PageProps) {
  return (
    <section className="space-y-4">
      <h1 className="font-mono text-2xl font-semibold">Block</h1>
      <p className="font-mono text-sm text-neutral-400">#{params.number}</p>
      <p className="text-neutral-400">TODO: block detail.</p>
    </section>
  );
}
