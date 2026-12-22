import type { HttpService } from '@nestjs/axios';
import type { ClassConstructor } from 'class-transformer';
import { firstValueFrom } from 'rxjs';
import { parseAs } from '../common/validation/parse-as';
import { outboundTraceparent } from '../observability/correlation';
import { DependencyUnavailable } from './errors/dependency-unavailable';
import type { HttpResponse } from './interfaces/http-response.interface';

export class HttpClient {
  constructor(
    private readonly name: string,
    private readonly http: HttpService,
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
    private readonly authorize?: () => Promise<string>,
  ) {}

  async request(
    method: 'GET' | 'POST' | 'PUT',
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
          responseType: 'text',
          validateStatus: () => true,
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
      throw new DependencyUnavailable(this.name);
    }
    return { status, body };
  }

  readOk<T extends object>(res: HttpResponse, dto: ClassConstructor<T>): T {
    if (res.status !== 200) throw new DependencyUnavailable(this.name);
    try {
      return parseAs(dto, res.body);
    } catch {
      throw new DependencyUnavailable(this.name);
    }
  }
}
