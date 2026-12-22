import { Logger } from '../../src/observability/logging';
import { Secret } from '../../src/common/sensitive/secret';
import { SecretsHarness } from './harness';
import { RunningService } from '../support/service';
import { SCENARIOS, REQUIRED_PATHS } from './scenarios';

/**
 * Written before the code it guards.
 *
 * Every path in REQUIRED_PATHS - success AND every failure - must have a
 * scenario that runs it end to end and then proves no secret escaped. Until a
 * phase lands a path's scenario, that path's test FAILS. That is intended: a
 * missing scenario is an unproven path, and an unproven path is the one that
 * leaks.
 */
describe('secrets: the harness catches a leak (positive control)', () => {
  // Without this, a harness that searched nowhere would pass every scenario.
  it('finds a secret written to a log line', () => {
    const h = new SecretsHarness();
    h.watch('correct horse battery staple');
    h.captureOutput();
    try {
      process.stdout.write('{"detail":"correct horse battery staple"}\n');
    } finally {
      h.stopCapturing();
    }
    expect(() => h.assertClean('control')).toThrow(/FR-004 violated/);
  });

  it('finds a secret in a recorded body, and not one the redacting type hid', () => {
    const h = new SecretsHarness();
    const secret = new Secret('another long secret value');
    h.watch(secret);
    h.record('outbound', { password: secret });
    expect(() => h.assertClean('redacted')).not.toThrow();
    h.record('outbound', { password: secret.reveal() });
    expect(() => h.assertClean('revealed')).toThrow(/outbound/);
  });

  it('finds a secret the service logger was handed by mistake', () => {
    const h = new SecretsHarness();
    h.watch('yet another long secret');
    h.captureOutput();
    try {
      new Logger('control').info('oops', { detail: 'yet another long secret' });
    } finally {
      h.stopCapturing();
    }
    expect(() => h.assertClean('logger')).toThrow();
  });
});

describe('secrets: every path is proven clean', () => {
  let svc: RunningService;

  beforeAll(async () => {
    svc = await RunningService.start();
    // A pass takes 100, and a reused database holds other runs' requests.
    await svc.owner.query('DELETE FROM delivery_outbox');
  });

  afterAll(() => svc.close());

  it.each(REQUIRED_PATHS)('%s', async (path) => {
    const scenario = SCENARIOS[path];
    if (!scenario) {
      throw new Error(`No secrets scenario yet for "${path}" - it lands with the phase that builds it`);
    }
    await scenario({ svc });
  });
});
