import type { Verdict } from './verdict.interface';

export type MessageHandler = (content: Buffer) => Promise<Verdict>;
