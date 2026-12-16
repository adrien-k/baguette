import { describe, it, expect, beforeEach } from 'vitest';
import { createTestDb } from '../../../test-utils/db.js';
import { requireOwnRecord } from '../hooks.js';

const db = createTestDb();

function app() {
  return { get: (key) => (key === 'db' ? db : undefined) };
}

async function insertSkill(userId, label) {
  const now = new Date().toISOString();
  const [id] = await db('skills').insert({
    user_id: userId,
    label,
    description: 'desc',
    content: 'body',
    created_at: now,
    updated_at: now,
  });
  return id;
}

describe('requireOwnRecord', () => {
  let ownerId;
  let otherId;
  let skillId;

  beforeEach(async () => {
    await db('users').insert([
      { github_id: 1, username: 'owner', status: 'approved' },
      { github_id: 2, username: 'other', status: 'approved' },
    ]);
    ownerId = (await db('users').where({ username: 'owner' }).first()).id;
    otherId = (await db('users').where({ username: 'other' }).first()).id;
    skillId = await insertSkill(ownerId, 'Owned');
  });

  function context(overrides = {}) {
    return {
      app: app(),
      id: skillId,
      method: 'patch',
      params: { provider: 'rest', user: { id: ownerId }, knex: { stale: true } },
      service: { options: { name: 'skills' } },
      ...overrides,
    };
  }

  it('skips internal calls when allowInternal is true and leaves params.knex alone', async () => {
    const hook = requireOwnRecord({ notFoundMessage: 'Skill not found' });
    const ctx = context({ params: { user: { id: otherId }, knex: { stale: true } } });
    const result = await hook(ctx);
    expect(result).toBe(ctx);
    expect(ctx.params.knex).toEqual({ stale: true });
    expect(ctx.params.owned).toBeUndefined();
  });

  it('still checks ownership for internal calls when allowInternal is false', async () => {
    const hook = requireOwnRecord({
      notFoundMessage: 'Skill not found',
      allowInternal: false,
    });
    const ctx = context({
      params: { user: { id: otherId }, knex: { stale: true } },
    });
    const err = await hook(ctx).then(
      () => null,
      (error) => error
    );
    expect(err).toBeNotFoundError();
    expect(err.message).toBe('Skill not found');
  });

  it('throws NotFound for a missing, blank, or non-finite id', async () => {
    const hook = requireOwnRecord({ notFoundMessage: 'Missing' });
    for (const id of [null, undefined, '', Number.NaN, { id: 1 }]) {
      const err = await hook(context({ id })).then(
        () => null,
        (error) => error
      );
      expect(err).toBeNotFoundError();
      expect(err.message).toBe('Missing');
    }
  });

  it('throws NotFound when the caller is missing or does not own the row', async () => {
    const hook = requireOwnRecord();
    const missingUser = await hook(
      context({ params: { provider: 'rest', user: {}, knex: {} } })
    ).then(
      () => null,
      (error) => error
    );
    expect(missingUser).toBeNotFoundError();
    expect(missingUser.message).toBe('Not found');

    const other = await hook(
      context({ params: { provider: 'rest', user: { id: otherId }, knex: {} } })
    ).then(
      () => null,
      (error) => error
    );
    expect(other).toBeNotFoundError();
  });

  it('stashes the row, clears knex, and reads the id from idFrom', async () => {
    const hook = requireOwnRecord({
      stashParam: 'existingSkill',
      notFoundMessage: 'Skill not found',
      idFrom(ctx) {
        return ctx.data?.id ?? ctx.id;
      },
    });
    const ctx = context({ id: null, data: { id: skillId } });
    await hook(ctx);
    expect(ctx.params.existingSkill.id).toBe(skillId);
    expect(ctx.params.existingSkill.user_id).toBe(ownerId);
    expect(ctx.params.knex).toBeUndefined();
  });

  it('defaults the table to context.service.options.name', async () => {
    const hook = requireOwnRecord({ notFoundMessage: 'Skill not found' });
    const ctx = context();
    ctx.params.knex = { stale: true };
    await hook(ctx);
    expect(ctx.params.knex).toBeUndefined();
  });

  it('throws NotFound when no table can be resolved', async () => {
    const hook = requireOwnRecord();
    const err = await hook(context({ service: {} })).then(
      () => null,
      (error) => error
    );
    expect(err).toBeNotFoundError();
    expect(err.message).toBe('Not found');
  });
});
