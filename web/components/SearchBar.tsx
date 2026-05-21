'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;

export function SearchBar() {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) return;
    if (ADDRESS.test(trimmed)) {
      router.push(`/address/${trimmed.toLowerCase()}`);
      setError(null);
      return;
    }
    if (HASH.test(trimmed)) {
      router.push(`/tx/${trimmed.toLowerCase()}`);
      setError(null);
      return;
    }
    if (/^\d+$/.test(trimmed)) {
      router.push(`/block/${trimmed}`);
      setError(null);
      return;
    }
    setError('enter an address, tx hash, or block number');
  }

  return (
    <form onSubmit={submit} className="flex items-center gap-2">
      <input
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="0x… address / tx / block #"
        className="w-72 rounded border border-neutral-800 bg-neutral-950 px-2 py-1 font-mono text-xs text-neutral-100 placeholder:text-neutral-600 focus:border-neutral-600 focus:outline-none"
        aria-label="Search"
      />
      {error && <span className="font-mono text-xs text-amber-400">{error}</span>}
    </form>
  );
}
