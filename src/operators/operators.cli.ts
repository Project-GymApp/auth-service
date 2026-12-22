import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { isEmail } from 'class-validator';
import { ApiError } from '../common/errors/api-error';
import { loadConfig } from '../config/app-config';
import { OperatorTokens } from '../crypto/operator-token.service';
import { OutboxCipher } from '../crypto/outbox-cipher.service';
import { SigningKeys } from '../crypto/signing-keys.service';
import { Totp } from '../crypto/totp.service';
import { withDatabase } from '../database/with-database';
import { DeliveryOutboxService } from '../messaging/delivery-outbox.service';
import { Metrics } from '../observability/metrics';
import { emailKey } from './email-key';
import { OperatorLinksService } from './operator-links.service';
import { OperatorSessionsService } from './operator-sessions.service';
import { OperatorsService } from './operators.service';

/**
 * The first operator, and a lone operator's way back (015 R-1108):
 *
 *   pnpm operator:create --name "Julián Rojas" --email julian@example.com
 *   pnpm operator:restart --email julian@example.com
 *
 * Run where the service runs, with its configuration. Everything is one
 * transaction; the running service sends the email. The link is never printed:
 * whoever runs the server cannot choose an operator's password.
 */
const USAGE = 'usage: operator:create --name "<name>" --email <address> | operator:restart --email <address>';

export async function run(args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { name: { type: 'string' }, email: { type: 'string' } } });
  const [command] = positionals;
  const name = values.name?.trim() ?? '';
  const email = values.email?.trim() ?? '';
  const creates = command === 'create';
  if ((!creates && command !== 'restart') || !isEmail(email) || email.length > 254) throw new Error(USAGE);
  if (creates && (!name || name.length > 120)) throw new Error(USAGE);

  const config = loadConfig(env);
  const deliveries = new DeliveryOutboxService(new OutboxCipher(config.AUTH_OUTBOX_KEY), config.DELIVERY_CEILING_HOURS, new Metrics());
  const links = new OperatorLinksService(new Totp(config.AUTH_OPERATOR_TOTP_KEY), deliveries);
  const sessions = new OperatorSessionsService(new OperatorTokens(SigningKeys.load(config.AUTH_SIGNING_KEYS_DIR, config.AUTH_SIGNING_KID)));

  return withDatabase(config.DATABASE_URL, async (db) => {
    const operators = new OperatorsService(db, links, sessions);
    try {
      const { id } = creates ? await operators.invite({ name, email }, null) : await operators.restart({ emailKey: emailKey(email) }, null);
      return `operator ${id}: an email with the link to set the password and the phone was requested`;
    } catch (err) {
      if (err instanceof ApiError && err.slug === 'operator-exists') throw new Error('there is already an operator with this email; use operator:restart', { cause: err });
      if (err instanceof ApiError && err.slug === 'not-found') throw new Error('no operator has this email; use operator:create', { cause: err });
      throw err;
    }
  });
}

if (require.main === module) {
  // A local .env, for development; variables already set always win.
  if (existsSync('.env')) process.loadEnvFile('.env');
  run(process.argv.slice(2), process.env).then(
    (done) => console.log(done),
    (err: Error) => {
      console.error(err.message);
      process.exit(1);
    },
  );
}
