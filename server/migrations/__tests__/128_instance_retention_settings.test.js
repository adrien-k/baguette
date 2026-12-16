import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedTestDb } from '../../test-utils/db.js';
import { down, up } from '../128_instance_retention_settings.js';

describe('128_instance_retention_settings', () => {
  let db;

  beforeAll(async () => {
    db = await createMigratedTestDb();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it('adds nullable retention columns and drops them with native ALTER TABLE', async () => {
    await up(db);
    expect(await db.schema.hasColumn('instance_settings', 'auto_archive_merged_days')).toBe(true);
    expect(await db.schema.hasColumn('instance_settings', 'event_log_retention_days')).toBe(true);

    await db('instance_settings').where({ id: 1 }).update({
      auto_archive_merged_days: 3,
      event_log_retention_days: 9,
    });
    const row = await db('instance_settings').where({ id: 1 }).first();
    expect(row.auto_archive_merged_days).toBe(3);
    expect(row.event_log_retention_days).toBe(9);

    await down(db);
    expect(await db.schema.hasColumn('instance_settings', 'auto_archive_merged_days')).toBe(false);
    expect(await db.schema.hasColumn('instance_settings', 'event_log_retention_days')).toBe(false);

    await up(db);
    expect(await db.schema.hasColumn('instance_settings', 'auto_archive_merged_days')).toBe(true);
    expect(await db.schema.hasColumn('instance_settings', 'event_log_retention_days')).toBe(true);
    const restored = await db('instance_settings').where({ id: 1 }).first();
    expect(restored.auto_archive_merged_days).toBeNull();
    expect(restored.event_log_retention_days).toBeNull();
  });
});
