import { outboundTraceparent } from '../observability/correlation';

/**
 * The one HTTP client for consumed contracts (research R-016).
 *
 * A fixed timeout, no retries, and no request proceeds on a failure (FR-071):
 * a timeout, a refused connection or a 5xx is DependencyUnavailable, which
 * each caller turns into its own refusal - a uniform 401 at sign-in, a 503
 * elsewhere. The person or operator retries; every operation is safe to repeat.
 *
 * Nothing about the request or response body is ever put in an error.
 */
export class DependencyUnavailable extends Error {
  constructor(readonly dependency: string) {
    super(`${dependency} unavailable`);
    this.name = 'DependencyUnavailable';
  }
}

export interface HttpResponse {
  readonly status: number;
  readonly body: unknown;
}

export class HttpClient {
  constructor(
    private readonly name: string,
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
  ) {}

  async request(
    method: 'GET' | 'POST',
    path: string,
    opts: { headers?: Record<string, string>; body?: string } = {},
  ): Promise<HttpResponse> {
    let res: Response;
    try {
      res = await fetch(new URL(path, this.baseUrl), {
        method,
        headers: {
          accept: 'application/json',
          traceparent: outboundTraceparent(),
          ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new DependencyUnavailable(this.name);
    }
    if (res.status >= 500) throw new DependencyUnavailable(this.name);
    let body: unknown;
    try {
      const text = await res.text();
      body = text ? JSON.parse(text) : undefined;
    } catch {
      // A provider answering with something other than JSON is not answering.
      throw new DependencyUnavailable(this.name);
    }
    return { status: res.status, body };
  }
}
