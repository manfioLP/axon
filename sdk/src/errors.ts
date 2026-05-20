export class AxonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AxonError';
  }
}

export class NotImplementedError extends AxonError {
  constructor(method: string) {
    super(`${method} is a v2-preview method and is not implemented in v1.`);
    this.name = 'NotImplementedError';
  }
}

export class RateLimitError extends AxonError {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super(`Rate limit exceeded. Retry after ${retryAfterMs}ms.`);
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
}

export class NotFoundError extends AxonError {
  constructor(resource: string) {
    super(`${resource} not found.`);
    this.name = 'NotFoundError';
  }
}
