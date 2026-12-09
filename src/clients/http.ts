import type { HttpService } from '@nestjs/axios';
import type { ClassConstructor } from 'class-transformer';
import { firstValueFrom } from 'rxjs';
import { parseAs } from '../common/validation/parse-as';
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
  /**
   * `authorize` supplies the service token this caller presents (001 C21,
   * FR-105). A provider refusing it answers 401 or 403, which no consumed
   * contract accepts as an answer, so the call fails closed like any other.
   */
  constructor(
    private readonly name: string,
    private readonly http: HttpService,
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
    private readonly authorize?: () => Promise<string>,
  ) {}

  async request(
    method: 'GET' | 'POST',
    path: string,
    opts: { headers?: Record<string, string>; body?: string } = {},
  ): Promise<HttpResponse> {
    const bearer: Record<string, string> = this.authorize ? { authorization: `Bearer ${await this.authorize()}` } : {};
    let status: number;
    let text: string;
    try {
      const res = await firstValueFrom(
        this.http.request<string>({
          method,
          url: new URL(path, this.baseUrl).toString(),
          headers: {
            ...bearer,
            accept: 'application/json',
            traceparent: outboundTraceparent(),
            ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
            ...opts.headers,
          },
          data: opts.body,
          // The body is read as text and parsed here, so an answer that is not JSON stays a failure.
          responseType: 'text',
          // A status is an answer to classify, never an exception (011 R-711).
          validateStatus: () => true,
          // The whole-request deadline; axios's own `timeout` is a socket-idle timer.
          signal: AbortSignal.timeout(this.timeoutMs),
        }),
      );
      status = res.status;
      text = res.data;
    } catch {
      throw new DependencyUnavailable(this.name);
    }
    if (status >= 500) throw new DependencyUnavailable(this.name);
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      // A provider answering with something other than JSON is not answering.
      throw new DependencyUnavailable(this.name);
    }
    return { status, body };
  }

  /** A 200 answer read as `dto`; anything else - another status, the wrong shape - is the provider failing. */
  readOk<T extends object>(res: HttpResponse, dto: ClassConstructor<T>): T {
    if (res.status !== 200) throw new DependencyUnavailable(this.name);
    try {
      return parseAs(dto, res.body);
    } catch {
      throw new DependencyUnavailable(this.name);
    }
  }
}
