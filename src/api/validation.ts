import type { z } from 'zod';
import { ApiError } from './error.filter';

/**
 * Parses a request body at the trust boundary. A failure names the fields at
 * fault and never their values - a body here may hold a password.
 */
export function parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((i) => i.path.join('.') || '(body)'))];
    throw new ApiError(400, 'bad-request', 'Malformed request', undefined, fields);
  }
  return parsed.data;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
