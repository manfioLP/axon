import type { Block } from '@axon/sdk';
import Link from 'next/link';
import { relativeTime } from '../lib/format';

export function LatestBlocks({ blocks }: { blocks: Block[] }) {
  return (
    <div className="rounded border border-neutral-800 bg-neutral-950/40">
      <div className="border-b border-neutral-800 px-4 py-3">
        <h2 className="font-mono text-sm font-semibold tracking-tight">Latest blocks</h2>
      </div>
      <ul className="divide-y divide-neutral-900">
        {blocks.length === 0 && (
          <li className="px-4 py-6 text-center text-sm text-neutral-500">No blocks indexed yet.</li>
        )}
        {blocks.map((block) => (
          <li
            key={block.number}
            className="flex items-baseline justify-between px-4 py-2 font-mono text-xs"
          >
            <Link
              href={`/block/${block.number}`}
              className="text-neutral-300 hover:text-neutral-100"
            >
              #{block.number.toLocaleString()}
            </Link>
            <span className="text-neutral-500">{relativeTime(block.timestamp)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
