/** A consumed contract failed: no answer, a 5xx, or an answer that cannot be read. */
export class DependencyUnavailable extends Error {
  constructor(readonly dependency: string) {
    super(`${dependency} unavailable`);
    this.name = 'DependencyUnavailable';
  }
}
