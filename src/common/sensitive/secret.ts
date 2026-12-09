import { Sensitive } from './sensitive';

/** A password: submitted at sign-in, redemption or change; only ever hashed. */
export class Secret extends Sensitive {}
