import { closePool } from './pool.js';
import { SCHEMA_SQL } from './schema.js';
import { query } from './pool.js';
import { seedSystemCategories } from './systemCategories.js';
import { DEMO_EMAIL, seedDemo } from './demo.js';

/**
 * Creates or resets the public demo account.
 *   DEMO_PASSWORD=... npm run db:seed-demo
 * Only that account's rows are deleted and rewritten.
 */
async function main() {
  const password = process.env.DEMO_PASSWORD;
  if (!password) throw new Error('Defina DEMO_PASSWORD (a palavra-passe da conta de demonstração).');
  await query(SCHEMA_SQL);
  await seedSystemCategories();
  const r = await seedDemo(password);
  console.log(`Demo pronta (${DEMO_EMAIL}): ${r.transactions} movimentos, ${r.recurring} regras fixas, ${r.budgets} orçamentos, ${r.goals} objectivos.`);
  await closePool();
}

main().catch(async (err) => {
  console.error(err);
  await closePool();
  process.exit(1);
});
