import { createHmac, randomUUID } from 'node:crypto';
import type { DeliveryPayload } from '../../src/messaging/interfaces/delivery-payload.interface';
import { OperatorsService } from '../../src/operators/operators.service';
import { type RunningService, urlOf } from './service';

/** The console's side of the operator port (015): no static credential, and each call from a source of its own. */
export interface TestOperator {
  id: string;
  name: string;
  email: string;
  /** Base32, as the set-up page shows it. */
  key: string;
  password: string;
}

let source = 0;
/** An address nobody else in this run uses, so one test's attempts never spend another's limit. */
export const someSource = () => `10.${(source >> 16) & 255}.${(source >> 8) & 255}.${source++ & 255}`;

export function callConsole(svc: RunningService, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; from?: string } = {}): Promise<Response> {
  return fetch(urlOf(svc.l.operator, `/operator/v1${path}`), {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { ...(init.body === undefined ? {} : { 'content-type': 'application/json' }), 'x-forwarded-for': init.from ?? someSource(), ...init.headers },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

/** What an authenticator application computes. Written apart from the service's own, so each checks the other. */
export function codeOf(base32Key: string, at = Date.now()): string {
  const bits = [...base32Key].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeUInt32BE(Math.floor(at / 30_000), 4);
  const mac = createHmac('sha1', key).update(counter).digest();
  const at4 = mac[19] & 15;
  return (((mac[at4] & 127) * 2 ** 24 + mac[at4 + 1] * 2 ** 16 + mac[at4 + 2] * 2 ** 8 + mac[at4 + 3]) % 1e6).toString().padStart(6, '0');
}

/** Requests waiting for this address and no gym. Another run's rows, sealed under another key, are skipped. */
export async function operatorMail(svc: RunningService, email: string): Promise<DeliveryPayload[]> {
  const { rows } = await svc.owner.query('SELECT id, ciphertext, iv, auth_tag FROM delivery_outbox WHERE tenant_id IS NULL ORDER BY occurred_at');
  return rows.flatMap((r) => {
    try {
      const mail = JSON.parse(svc.w.cipher.open({ ciphertext: r.ciphertext, iv: r.iv, authTag: r.auth_tag }, r.id)) as DeliveryPayload;
      return mail.to === email ? [mail] : [];
    } catch {
      return [];
    }
  });
}

export async function lastLink(svc: RunningService, email: string): Promise<string> {
  const link = (await operatorMail(svc, email)).filter((m) => m.capability).pop()?.capability;
  if (!link) throw new Error('no link was requested for this address');
  return link;
}

export async function invited(svc: RunningService): Promise<TestOperator & { link: string }> {
  const email = `operator-${randomUUID()}@example.test`;
  const name = 'Julián Rojas';
  const { id } = await svc.l.operator.get(OperatorsService).invite({ name, email }, null);
  const link = await lastLink(svc, email);
  const { key } = (await (await callConsole(svc, '/access/enrolment', { body: { link } })).json()) as { key: string };
  return { id, name, email, key, password: `operator secret ${randomUUID()}`, link };
}

export async function activeOperator(svc: RunningService): Promise<TestOperator> {
  const o = await invited(svc);
  const res = await callConsole(svc, '/access', { body: { link: o.link, password: o.password, code: codeOf(o.key) } });
  if (res.status !== 200) throw new Error(`setting access answered ${res.status}`);
  return o;
}

/** Forgets the last code used, so a test enters again without waiting 30 seconds. */
export async function freshCode(svc: RunningService, o: TestOperator): Promise<string> {
  await svc.owner.query('UPDATE operators SET totp_last_step = NULL WHERE id = $1', [o.id]);
  return codeOf(o.key);
}

export interface TestSession {
  sessionToken: string;
  accessToken: string;
  expiresIn: number;
  endsAt: string;
}

export async function enter(svc: RunningService, o: TestOperator): Promise<TestSession> {
  const res = await callConsole(svc, '/session', { body: { email: o.email, password: o.password, code: await freshCode(svc, o) } });
  if (res.status !== 200) throw new Error(`entering answered ${res.status}`);
  return (await res.json()) as TestSession;
}

export const bearer = (s: { accessToken: string }) => ({ authorization: `Bearer ${s.accessToken}` });
export const renew = (svc: RunningService, sessionToken: string) => callConsole(svc, '/session/renew', { body: { sessionToken } });
