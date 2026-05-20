interface PageProps {
  params: { address: string };
}

export default function AddressPage({ params }: PageProps) {
  return (
    <section className="space-y-4">
      <h1 className="font-mono text-2xl font-semibold">Address</h1>
      <p className="font-mono text-sm text-neutral-400">{params.address}</p>
      <p className="text-neutral-400">
        TODO: address summary, recent activity, live event feed.
      </p>
    </section>
  );
}
