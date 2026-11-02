import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { currentContext } from '../observability/correlation';
import { Logger, errorCode } from '../observability/logging';
import { DependencyUnavailable } from '../clients/http';

/**
 * 001's error shape (001 contracts/README.md, *Error shape*) for every
 * response that is not a success.
 *
 * Two rules carry the weight:
 * - Not found and another tenant's record are one response, `404`, built by
 *   one constructor. Never `403`, which would disclose that it exists.
 * - Nothing from the request is echoed. A framework exception's message can
 *   quote the body - a JSON parse error quotes the offending text, which may be
 *   a password - so only ApiError's own fixed text ever reaches a response.
 */
const TYPE_BASE = 'https://virtue.app/errors/';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly slug: string,
    readonly title: string,
    readonly detail?: string,
    readonly fields: readonly string[] = [],
  ) {
    super(title);
  }

  /** Unknown, inactive, or another gym's - indistinguishable on purpose. */
  static notFound(): ApiError {
    return new ApiError(404, 'not-found', 'Not found');
  }

  static unauthorized(slug = 'unauthorized', title = 'Authentication required'): ApiError {
    return new ApiError(401, slug, title);
  }

  static forbidden(): ApiError {
    return new ApiError(403, 'forbidden', 'Permission required');
  }

  static dependencyUnavailable(): ApiError {
    return new ApiError(503, 'dependency-unavailable', 'A required service is unavailable', 'Safe to retry.');
  }
}

const GENERIC: Record<number, [string, string]> = {
  400: ['bad-request', 'Malformed request'],
  401: ['unauthorized', 'Authentication required'],
  403: ['forbidden', 'Permission required'],
  404: ['not-found', 'Not found'],
  405: ['method-not-allowed', 'Method not allowed'],
  413: ['payload-too-large', 'Request too large'],
  415: ['unsupported-media-type', 'Unsupported media type'],
  422: ['validation-failed', 'Validation failed'],
};

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('http');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    let status: number;
    let slug: string;
    let title: string;
    let detail: string | undefined;
    let fields: readonly string[] = [];

    if (exception instanceof DependencyUnavailable) {
      // A consumed contract failed and nothing proceeded (FR-071). Paths that
      // must refuse uniformly instead (sign-in) catch it before it gets here.
      exception = ApiError.dependencyUnavailable();
    }
    if (exception instanceof ApiError) {
      ({ status, slug, title, detail, fields } = exception);
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      [slug, title] = GENERIC[status] ?? (status >= 500 ? ['internal', 'Internal error'] : ['bad-request', 'Malformed request']);
    } else {
      status = 500;
      [slug, title] = ['internal', 'Internal error'];
    }

    if (status >= 500 && status !== 503) this.log.error('request failed', { outcome: slug, failureClass: errorCode(exception) });

    res.status(status).json({
      type: TYPE_BASE + slug,
      title,
      status,
      ...(detail ? { detail } : {}),
      instance: req.path,
      correlationId: currentContext()?.traceId,
      errors: fields.map((field) => ({ field })),
    });
  }
}
