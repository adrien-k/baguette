import { KnexService } from '@feathersjs/knex';
import { BadRequest, Conflict, Forbidden, NotFound } from 'feathers/errors';
import { requireUser, maskValue, encryptFields, decryptFields } from './hooks.js';
import { DEFAULT_PAGINATE } from '../../config.js';

/**
 * Secrets: global (user_id null) and personal (user_id set).
 * Personal values override global keys when resolving session env.
 */
class SecretsService extends KnexService {
  async find(params) {
    const userId = params.user?.id;
    const isAdmin = !!params.user?.admin;
    const query = this.options.Model('secrets').orderBy('key');
    if (isAdmin) {
      query.where((qb) => {
        qb.whereNull('user_id');
        if (userId) qb.orWhere({ user_id: userId });
      });
    } else if (userId) {
      query.where({ user_id: userId });
    } else {
      return { data: [], total: 0, limit: 0, skip: 0 };
    }
    const rows = await query;
    return { data: rows, total: rows.length, limit: rows.length, skip: 0 };
  }

  async get(id, params) {
    const row = await this.options.Model('secrets').where({ id }).first();
    if (!row) throw new NotFound('Secret not found');
    if (row.user_id == null && params.provider && !params.user?.admin) {
      throw new Forbidden('Admin required');
    }
    if (row.user_id != null && String(row.user_id) !== String(params.user?.id)) {
      throw new Forbidden('Not allowed to access this secret');
    }
    return row;
  }

  async create(data, params) {
    const userId = params.user?.id;
    if (!userId) throw new Forbidden('Not authenticated');

    const key = String(data.key || '').trim();
    if (!key) throw new Error('key is required');

    const user_id = data.scope === 'global' ? null : userId;
    const db = this.options.Model;
    const existingQuery = db('secrets').where({ key });
    const existing =
      user_id == null
        ? await existingQuery.whereNull('user_id').first()
        : await existingQuery.where({ user_id }).first();

    const value_encrypted = data.value_encrypted ?? null;
    if (existing) {
      await db('secrets').where({ id: existing.id }).update({ value_encrypted });
      return db('secrets').where({ id: existing.id }).first();
    }

    const [id] = await db('secrets').insert({ key, value_encrypted, user_id });
    return db('secrets').where({ id }).first();
  }

  async patch(id, data, params) {
    const row = await this.get(id, params);
    const db = this.options.Model;
    const updates = {};

    if (data.key !== undefined) {
      const key = String(data.key || '').trim();
      if (!key) throw new BadRequest('key is required');
      if (key !== row.key) {
        const existingQuery = db('secrets').where({ key }).whereNot({ id });
        const existing =
          row.user_id == null
            ? await existingQuery.whereNull('user_id').first()
            : await existingQuery.where({ user_id: row.user_id }).first();
        if (existing) throw new Conflict('A secret with this key already exists');
        updates.key = key;
      }
    }

    if (data.value_encrypted !== undefined) {
      updates.value_encrypted = data.value_encrypted;
    }

    if (Object.keys(updates).length === 0) return row;
    await db('secrets').where({ id }).update(updates);
    return db('secrets').where({ id }).first();
  }

  async remove(id, params) {
    const row = await this.get(id, params);
    await this.options.Model('secrets').where({ id }).delete();
    return row;
  }
}

const encryptSecretValue = encryptFields({ value: 'value_encrypted' });
const decryptSecretValue = decryptFields({ value: 'value_encrypted' });

function maskSecretValues(context) {
  if (!context.params.provider) return context;
  const mask = ({ value, ...row }) => ({
    ...row,
    safeValue: value ?? maskValue(value),
  });
  if (context.result?.data) {
    context.result.data = context.result.data.map(mask);
  } else if (Array.isArray(context.result)) {
    context.result = context.result.map(mask);
  } else if (context.result && typeof context.result === 'object' && 'value' in context.result) {
    context.result = mask(context.result);
  }
  return context;
}

function requireAdminForGlobalSecretCreate(context) {
  if (!context.params.provider) return context;
  if (context.data?.scope === 'global' && !context.params.user?.admin) {
    throw new Forbidden('Admin required');
  }
  return context;
}

async function requireAdminForGlobalSecretMutate(context) {
  if (!context.params.provider) return context;
  if (context.method === 'create') return context;
  const row = await context.app.get('db')('secrets').where({ id: context.id }).first();
  if (row?.user_id == null && !context.params.user?.admin) {
    throw new Forbidden('Admin required');
  }
  return context;
}

const secretsHooks = {
  before: {
    all: [requireUser],
    create: [requireAdminForGlobalSecretCreate, encryptSecretValue],
    patch: [requireAdminForGlobalSecretMutate, encryptSecretValue],
    remove: [requireAdminForGlobalSecretMutate],
  },
  after: {
    find: [decryptSecretValue, maskSecretValues],
    get: [decryptSecretValue, maskSecretValues],
    create: [decryptSecretValue, maskSecretValues],
    patch: [decryptSecretValue, maskSecretValues],
    remove: [decryptSecretValue, maskSecretValues],
  },
};

export function registerSecretsService(app, path = 'secrets') {
  const options = {
    Model: app.get('db'),
    name: 'secrets',
    id: 'id',
    paginate: DEFAULT_PAGINATE,
  };
  app.use(path, new SecretsService(options));
  app.service(path).hooks(secretsHooks);
}
