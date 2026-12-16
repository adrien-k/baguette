import { encrypt, decrypt } from '../lib/encrypt.js';

/**
 * Encrypt secrets.value at rest into secrets.value_encrypted and drop the plaintext column.
 * Uses native SQLite ALTER TABLE ... DROP COLUMN (SQLite 3.35+) to avoid Knex table rebuilds.
 */
export async function up(knex) {
  if (!(await knex.schema.hasColumn('secrets', 'value_encrypted'))) {
    await knex.schema.alterTable('secrets', (t) => {
      t.text('value_encrypted').nullable();
    });
  }

  if (!(await knex.schema.hasColumn('secrets', 'value'))) {
    return;
  }

  const rows = await knex('secrets')
    .whereNotNull('value')
    .where('value', '!=', '')
    .whereNull('value_encrypted')
    .select('id', 'value');

  for (const row of rows) {
    await knex('secrets')
      .where({ id: row.id })
      .update({ value_encrypted: encrypt(row.value) });
  }

  await knex.raw('ALTER TABLE secrets DROP COLUMN value');
}

export async function down(knex) {
  if (!(await knex.schema.hasColumn('secrets', 'value_encrypted'))) {
    return;
  }

  if (!(await knex.schema.hasColumn('secrets', 'value'))) {
    await knex.raw("ALTER TABLE secrets ADD COLUMN value TEXT NOT NULL DEFAULT ''");
  }

  const rows = await knex('secrets').select('id', 'value_encrypted');
  for (const row of rows) {
    if (row.value_encrypted) {
      try {
        await knex('secrets')
          .where({ id: row.id })
          .update({ value: decrypt(row.value_encrypted) });
      } catch {
        // leave default ''
      }
    }
  }

  await knex.raw('ALTER TABLE secrets DROP COLUMN value_encrypted');
}
