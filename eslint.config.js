const tseslint = require('typescript-eslint');

/**
 * The "must never have" list in tasks.md, enforced where it can be rather than
 * left to review. The rest - which db.ts exports may be used outside
 * src/persistence - is tests/architecture/db-access.spec.ts.
 */
const FORBIDDEN_IN_SRC = [
  {
    name: 'pg',
    message: 'Only src/persistence/ may reach the driver. Everything else goes through withTenant() or asSystem() (research R-002).',
  },
  { name: 'typeorm', message: 'No ORM: the transaction boundary must stay a visible line of code (research R-002).' },
  { name: '@prisma/client', message: 'No ORM (research R-002).' },
  { name: 'drizzle-orm', message: 'No ORM (research R-002).' },
  { name: 'ioredis', message: 'No cache (plan, Deliberately not built).' },
  { name: 'redis', message: 'No cache (plan, Deliberately not built).' },
  { name: 'bullmq', message: 'No job library (plan, Deliberately not built).' },
  { name: 'pg-boss', message: 'No job library (plan, Deliberately not built).' },
];

module.exports = tseslint.config(
  { ignores: ['node_modules/', 'dist/', 'build/', 'coverage/', 'deps/', '*.min.js'] },
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { paths: FORBIDDEN_IN_SRC }] },
  },
  {
    // The single permitted exception, declared last so it wins.
    files: ['src/persistence/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: FORBIDDEN_IN_SRC.filter((p) => p.name !== 'pg') }],
    },
  },
  { files: ['tests/**/*.ts'], rules: { '@typescript-eslint/no-unused-vars': 'off' } },
  {
    // CommonJS config and tooling files legitimately use require().
    files: ['*.js', 'tests/sequencer.js'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
);
