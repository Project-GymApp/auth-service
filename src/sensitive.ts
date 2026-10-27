import { inspect } from 'node:util';

const REDACTED = '[redacted]';

/**
 * The only types that hold secret material (plan, *Structure Decision*).
 *
 * The value sits in a true private field, so spreading, `Object.keys`,
 * `JSON.stringify`, template interpolation, `util.inspect` and every logger
 * built on them see `[redacted]`. Reaching the value takes a call to
 * `reveal()`, which is greppable and reviewable - the point is that leaking
 * one must be deliberate (research R-017).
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

/** A password: submitted at sign-in, redemption or change; only ever hashed. */
export class Secret extends Sensitive {}

/** A secret-setting capability: activation or recovery link token. */
export class Capability extends Sensitive {}

/** A renewal token. Carries its tenant as a non-secret prefix (research R-003). */
export class RefreshToken extends Sensitive {}

/** An address passing through for one message. Never stored (FR-016). */
export class EmailAddress extends Sensitive {}
