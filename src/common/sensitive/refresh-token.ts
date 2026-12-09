import { Sensitive } from './sensitive';

/** A renewal token. Carries its tenant as a non-secret prefix. */
export class RefreshToken extends Sensitive {}
