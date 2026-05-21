// Sourcify lookup helper.
//
// Sourcify (https://sourcify.dev) hosts a free repository of verified
// Solidity contract metadata. For a given chain + address, the public repo
// returns a `metadata.json` (the Solidity compiler's standard output) which
// contains the ABI and — when the contract was compiled with the storage
// layout output flag — a storage_layout entry.
//
// We try `full_match` first, fall back to `partial_match`.

const BASE = 'https://repo.sourcify.dev/contracts';
const FETCH_TIMEOUT_MS = 8_000;

export interface SourcifyResult {
  matchKind: 'full' | 'partial';
  abi: unknown;
  sourceCode: string | null;
  compilerVersion: string | null;
  storageLayout: unknown | null;
  bytecodeHash: string | null;
}

export interface SourcifyMetadata {
  output?: {
    abi?: unknown;
    storageLayout?: unknown;
  };
  compiler?: { version?: string };
  sources?: Record<string, { content?: string }>;
  settings?: { compilationTarget?: Record<string, string> };
}

export async function fetchFromSourcify(
  chainId: number,
  address: string,
): Promise<SourcifyResult | null> {
  const lower = address.toLowerCase();
  for (const matchKind of ['full_match', 'partial_match'] as const) {
    const url = `${BASE}/${matchKind}/${chainId}/${lower}/metadata.json`;
    const metadata = await tryFetchJson<SourcifyMetadata>(url);
    if (!metadata) continue;

    const abi = metadata.output?.abi;
    if (!abi) continue;

    const sourceCode = mergeSources(metadata.sources);

    return {
      matchKind: matchKind === 'full_match' ? 'full' : 'partial',
      abi,
      sourceCode,
      compilerVersion: metadata.compiler?.version ?? null,
      storageLayout: metadata.output?.storageLayout ?? null,
      bytecodeHash: null,
    };
  }
  return null;
}

function mergeSources(sources: SourcifyMetadata['sources']): string | null {
  if (!sources) return null;
  const parts: string[] = [];
  for (const [path, src] of Object.entries(sources)) {
    if (typeof src?.content === 'string') {
      parts.push(`// ----- ${path} -----\n${src.content}`);
    }
  }
  return parts.length > 0 ? parts.join('\n\n') : null;
}

async function tryFetchJson<T>(url: string): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
