import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMigratedTestDb } from '../../test-utils/db.js';
import { down, up } from '../131_drop_instance_retention_settings.js';

describe('131_drop_instance_retention_settings', () => {
  let db;

  beforeAll(async () => {
    db = await createMigratedTestDb();
  });

  afterAll(async () => {
    await db?.destroy();
  });

  it('drops retention columns and restores them on down', async () => {
    expect(await db.schema.hasColumn('instance_settings', 'auto_archive_merged_days')).toBe(false);
    expect(await db.schema.hasColumn('instance_settings', 'event_log_retention_days')).toBe(false);

    await down(db);
    expect(await db.schema.hasColumn('instance_settings', 'auto_archive_merged_days')).toBe(true);
    expect(await db.schema.hasColumn('instance_settings', 'event_log_retention_days')).toBe(true);

    await up(db);
    expect(await db.schema.hasColumn('instance_settings', 'auto_archive_merged_days')).toBe(false);
    expect(await db.schema.hasColumn('instance_settings', 'event_log_retention_days')).toBe(false);
  });
});
