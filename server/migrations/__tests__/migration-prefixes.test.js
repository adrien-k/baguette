/**
 * Guard against duplicate Knex migration prefixes.
 *
 * Prefixes <= 131 are legacy and may collide (execution order then falls back
 * to alphabetical filename sort). New migrations must use a unique prefix > 131.
 * Filenames are never renamed: Knex records applied names in knex_migrations.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it } from 'vitest';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Highest prefix that is allowed to collide. Newer prefixes must be unique.
 * 130/131 already shipped from parallel PRs (filenames are never renamed).
 */
export const LEGACY_PREFIX_MAX = 131;

/**
 * @param {string[]} filenames basenames or paths of migration files
 * @param {number} [legacyMax]
 * @returns {number[]} prefixes above legacyMax that appear more than once, ascending
 */
export function duplicatePrefixesAbove(filenames, legacyMax = LEGACY_PREFIX_MAX) {
  const counts = new Map();
  for (const name of filenames) {
    const match = /^(\d+)_/.exec(path.basename(name));
    if (!match) continue;
    const prefix = Number(match[1]);
    if (!Number.isInteger(prefix) || prefix <= legacyMax) continue;
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  const duplicates = [];
  for (const [prefix, count] of counts) {
    if (count > 1) duplicates.push(prefix);
  }
  duplicates.sort((a, b) => a - b);
  return duplicates;
}

/**
 * @param {string[]} filenames
 * @param {number} [legacyMax]
 */
export function assertUniqueMigrationPrefixes(filenames, legacyMax = LEGACY_PREFIX_MAX) {
  const duplicates = duplicatePrefixesAbove(filenames, legacyMax);
  if (duplicates.length === 0) return;
  const listed = duplicates.map((prefix) => String(prefix)).join(', ');
  throw new Error(`Duplicate migration prefixes above ${legacyMax}: ${listed}`);
}

function listMigrationFiles(dir) {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.js'));
}

describe('migration prefixes > 131 are unique', () => {
  it('current server/migrations files have unique prefixes above 131', () => {
    const files = listMigrationFiles(migrationsDir);
    expect(duplicatePrefixesAbove(files)).toEqual([]);
    expect(() => assertUniqueMigrationPrefixes(files)).not.toThrow();
  });

  it('fails when two 132_*.js files share a prefix', () => {
    const simulated = [
      '121_telegram_user_id.js',
      '126_encrypt_secrets_value.js',
      '132_first.js',
      '132_second.js',
      '131_legacy_a.js',
      '131_legacy_b.js',
    ];
    expect(duplicatePrefixesAbove(simulated)).toEqual([132]);
    expect(() => assertUniqueMigrationPrefixes(simulated)).toThrow(/132/);
  });
});
