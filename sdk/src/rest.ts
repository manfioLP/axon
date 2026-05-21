import type { ErrorResponse } from 'axon-explorer-api/types';
import { AxonError, NotFoundError, RateLimitError } from './errors.js';

export interface RestClientOptions {
  apiUrl: string;
  apiKey?: string;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

export class RestClient {
  private readonly apiUrl: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;

  constructor(opts: RestClientOptions) {
    this.apiUrl = opts.apiUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async get<T>(path: string, query?: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(this.apiUrl + path);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v === undefined || v === '') continue;
        url.searchParams.set(k, String(v));
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'GET',
        headers: this.headers(),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new AxonError(`request timed out after ${this.timeoutMs}ms: GET ${path}`);
      }
      throw new AxonError(
        `network error on GET ${path}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }

    if (res.ok) {
      return (await res.json()) as T;
    }
    await this.throwForResponse(res, path);
    // Unreachable — throwForResponse always throws.
    throw new AxonError('unreachable');
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    const url = new URL(this.apiUrl + path);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { ...this.headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new AxonError(`request timed out after ${this.timeoutMs}ms: POST ${path}`);
      }
      throw new AxonError(
        `network error on POST ${path}: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }

    if (res.ok) {
      return (await res.json()) as T;
    }
    await this.throwForResponse(res, path);
    throw new AxonError('unreachable');
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { Accept: 'application/json' };
    if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  private async throwForResponse(res: Response, path: string): Promise<never> {
    let body: ErrorResponse | undefined;
    try {
      body = (await res.json()) as ErrorResponse;
    } catch {
      // Body wasn't JSON; fall through to generic message.
    }
    if (res.status === 429) {
      const retryAfter = res.headers.get('Retry-After');
      const seconds = retryAfter ? Number(retryAfter) : 60;
      const ms = Number.isFinite(seconds) ? seconds * 1000 : 60_000;
      throw new RateLimitError(ms);
    }
    if (res.status === 404) {
      throw new NotFoundError(path);
    }
    const message = body?.error?.message ?? `HTTP ${res.status} ${res.statusText} on GET ${path}`;
    throw new AxonError(message);
  }
}
