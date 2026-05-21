import type { Block, Event } from '@axon/sdk';
import { LatestBlocks } from '../components/LatestBlocks';
import { LiveStream } from '../components/LiveStream';
import { HOME_FEED_CONTRACTS, createServerClient } from '../lib/sdk';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function HomePage() {
  const client = createServerClient();

  const [initialEvents, latestBlocks] = await Promise.all([
    initialFeedEvents(client),
    safeListBlocks(client),
  ]);

  return (
    <section className="grid grid-cols-1 gap-6 lg:grid-cols-[2fr_1fr]">
      <LiveStream
        initialEvents={initialEvents}
        filters={HOME_FEED_CONTRACTS.map((c) => ({
          kind: 'contract' as const,
          contractAddress: c.address,
        }))}
        sourceLabel={HOME_FEED_CONTRACTS.map((c) => c.label).join(' · ')}
      />
      <div className="space-y-6">
        <LatestBlocks blocks={latestBlocks} />
        <FeedSourcesPanel />
      </div>
    </section>
  );
}

async function initialFeedEvents(client: ReturnType<typeof createServerClient>): Promise<Event[]> {
  // Seed the client UI with the most recent decoded events for the feed
  // contracts so the page isn't empty for the first ~12s while we wait for
  // the next mainnet block. One REST call per contract is cheap.
  try {
    const pages = await Promise.all(
      HOME_FEED_CONTRACTS.map((c) =>
        client.events.list({ contractAddress: c.address, limit: 10 }).catch(() => null),
      ),
    );
    const merged = pages.flatMap((page) => page?.data ?? []);
    merged.sort((a, b) => {
      if (b.blockNumber !== a.blockNumber) return b.blockNumber - a.blockNumber;
      return b.logIndex - a.logIndex;
    });
    return merged.slice(0, 30);
  } catch {
    return [];
  }
}

async function safeListBlocks(client: ReturnType<typeof createServerClient>): Promise<Block[]> {
  try {
    const page = await client.blocks.list({ limit: 10 });
    return page.data;
  } catch {
    return [];
  }
}

function FeedSourcesPanel() {
  return (
    <div className="rounded border border-neutral-800 bg-neutral-950/40 p-4 text-xs text-neutral-500">
      <h3 className="mb-2 font-mono text-sm font-semibold text-neutral-300">About this feed</h3>
      <p>
        v1 streams events from a small set of seeded contracts (USDC, WETH). A global all-events
        feed is on the roadmap. Open any contract page to see its own live stream.
      </p>
    </div>
  );
}
