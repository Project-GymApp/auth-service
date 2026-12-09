import { inspect } from 'node:util';

const REDACTED = '[redacted]';

/**
 * The only types that hold secret material.
 *
 * The value sits in a true private field, so spreading, `Object.keys`,
 * `JSON.stringify`, template interpolation, `util.inspect` and every logger
 * built on them see `[redacted]`. Reaching the value takes a call to
 * `reveal()`, which is greppable and reviewable - the point is that leaking
 * one must be deliberate.
 */
export abstract class Sensitive {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  get length(): number {
    return this.#value.length;
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }

  [Symbol.toPrimitive](): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}
