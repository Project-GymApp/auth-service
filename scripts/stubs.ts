import { Stubs } from '../tests/support/stubs';

/**
 * People and Organization stubs for quickstart: one tenant "gimnasio-norte",
 * one active staff member owner@example.test. Ports match .env.example.
 *
 *   pnpm dev:stubs
 */
async function main(): Promise<void> {
  const stubs = await Stubs.start({ people: 18082, organization: 18081 });
  const tenant = stubs.addTenant({ slug: 'gimnasio-norte', name: 'Gimnasio Norte' });
  const owner = stubs.addStaff(tenant.tenantId, { email: 'owner@example.test' });

  console.log(`People       ${stubs.peopleUrl}`);
  console.log(`Organization ${stubs.organizationUrl}`);
  console.log(`TENANT=${tenant.tenantId}`);
  console.log(`STAFF=${owner.staffId}`);

  process.once('SIGINT', () => void stubs.stop().then(() => process.exit(0)));
}

void main();
