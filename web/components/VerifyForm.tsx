'use client';

import { AxonError, type Contract, NotFoundError } from '@axon/sdk';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { getBrowserClient } from '../lib/sdk';

type Mode = 'sourcify' | 'manual';
type Status =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'ok'; contract: Contract }
  | { kind: 'err'; message: string };

export function VerifyForm({ address }: { address: string }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>('sourcify');
  const [abiText, setAbiText] = useState('');
  const [sourceCode, setSourceCode] = useState('');
  const [compilerVersion, setCompilerVersion] = useState('');
  const [status, setStatus] = useState<Status>({ kind: 'idle' });

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStatus({ kind: 'busy' });
    try {
      const client = getBrowserClient();
      let result: Contract;
      if (mode === 'sourcify') {
        result = await client.contracts.verifyFromSourcify(address);
      } else {
        let abi: unknown[];
        try {
          const parsed = JSON.parse(abiText) as unknown;
          if (!Array.isArray(parsed)) throw new Error('ABI must be a JSON array');
          abi = parsed;
        } catch (err) {
          setStatus({
            kind: 'err',
            message: err instanceof Error ? err.message : 'invalid ABI JSON',
          });
          return;
        }
        result = await client.contracts.verifyManual(address, {
          abi,
          sourceCode: sourceCode || undefined,
          compilerVersion: compilerVersion || undefined,
        });
      }
      setStatus({ kind: 'ok', contract: result });
      router.refresh();
    } catch (err) {
      const message =
        err instanceof NotFoundError
          ? 'Sourcify has no metadata for this contract. Try the manual form.'
          : err instanceof AxonError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'verification failed';
      setStatus({ kind: 'err', message });
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <fieldset className="rounded border border-neutral-800 bg-neutral-950/40 p-4">
        <legend className="px-2 font-mono text-xs text-neutral-400">Source</legend>
        <label className="flex items-center gap-2 font-mono text-sm">
          <input
            type="radio"
            name="mode"
            checked={mode === 'sourcify'}
            onChange={() => setMode('sourcify')}
          />
          <span>Sourcify (recommended)</span>
        </label>
        <label className="mt-1 flex items-center gap-2 font-mono text-sm">
          <input
            type="radio"
            name="mode"
            checked={mode === 'manual'}
            onChange={() => setMode('manual')}
          />
          <span>Manual ABI paste-in</span>
        </label>
      </fieldset>

      {mode === 'manual' && (
        <fieldset className="space-y-3 rounded border border-neutral-800 bg-neutral-950/40 p-4">
          <legend className="px-2 font-mono text-xs text-neutral-400">Manual</legend>
          <label className="block font-mono text-xs">
            <span className="block text-neutral-400">ABI (JSON array)</span>
            <textarea
              value={abiText}
              onChange={(e) => setAbiText(e.target.value)}
              rows={10}
              placeholder='[{"type":"event","name":"Transfer","inputs":[...]}, ...]'
              className="mt-1 w-full rounded border border-neutral-800 bg-neutral-950 p-2 font-mono text-xs text-neutral-100 focus:border-neutral-600 focus:outline-none"
              required
            />
          </label>
          <label className="block font-mono text-xs">
            <span className="block text-neutral-400">Compiler version (optional)</span>
            <input
              type="text"
              value={compilerVersion}
              onChange={(e) => setCompilerVersion(e.target.value)}
              placeholder="0.8.21+commit.d9974bed"
              className="mt-1 w-full rounded border border-neutral-800 bg-neutral-950 p-2 font-mono text-xs text-neutral-100 focus:border-neutral-600 focus:outline-none"
            />
          </label>
          <label className="block font-mono text-xs">
            <span className="block text-neutral-400">
              Source code (optional, paste-only — no recompile)
            </span>
            <textarea
              value={sourceCode}
              onChange={(e) => setSourceCode(e.target.value)}
              rows={6}
              className="mt-1 w-full rounded border border-neutral-800 bg-neutral-950 p-2 font-mono text-xs text-neutral-100 focus:border-neutral-600 focus:outline-none"
            />
          </label>
        </fieldset>
      )}

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={status.kind === 'busy'}
          className="rounded border border-emerald-700 bg-emerald-950 px-3 py-1 font-mono text-xs text-emerald-200 disabled:opacity-50"
        >
          {status.kind === 'busy' ? 'verifying…' : 'verify'}
        </button>
        {status.kind === 'ok' && (
          <span className="font-mono text-xs text-emerald-300">
            verified ✓ ({Array.isArray(status.contract.abi) ? status.contract.abi.length : 0} ABI
            entries)
          </span>
        )}
        {status.kind === 'err' && (
          <span className="font-mono text-xs text-amber-300">{status.message}</span>
        )}
      </div>
    </form>
  );
}
