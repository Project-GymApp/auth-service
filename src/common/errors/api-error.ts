export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly slug: string,
    readonly title: string,
    readonly detail?: string,
    readonly fields: readonly string[] = [],
    /** Fixed members added to the problem body; never anything taken from the request. */
    readonly extensions: Readonly<Record<string, unknown>> = {},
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
