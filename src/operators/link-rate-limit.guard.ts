import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiError } from '../common/errors/api-error';
import { OriginRateLimit } from '../common/origin-rate-limit';

/** The routes an emailed link opens: 30 an hour for each source, and past it a 429 that says so (015 R-1106). */
const PER_ORIGIN_PER_HOUR = 30;

@Injectable()
export class LinkRateLimitGuard implements CanActivate {
  private readonly perOrigin = new OriginRateLimit(PER_ORIGIN_PER_HOUR);

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const origin = http.getRequest<Request>().ip ?? 'unknown';
    if (this.perOrigin.allow(origin)) return true;
    http.getResponse<Response>().setHeader('Retry-After', this.perOrigin.retryAfterSeconds(origin));
    throw new ApiError(429, 'too-many-attempts', 'Too many attempts', 'Try again later.');
  }
}
