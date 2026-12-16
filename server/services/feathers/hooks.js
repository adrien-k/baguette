import { NotAuthenticated, Forbidden, NotFound } from 'feathers/errors';
import { encrypt, decrypt } from '../../lib/encrypt.js';

export function maskValue(value) {
  if (!value || value.length <= 6) return '••••••';
  return value.slice(0, 3) + '•'.repeat(Math.min(value.length - 6, 10)) + value.slice(-3);
}

/**
 * Before hook factory: encrypts plain field(s) into their encrypted column counterparts.
 * fieldMap: { plainField: 'encrypted_column_name', ... }
 */
export function encryptFields(fieldMap) {
  return (context) => {
    for (const [plain, encrypted] of Object.entries(fieldMap)) {
      if (context.data[plain] !== undefined) {
        context.data[encrypted] = context.data[plain] ? encrypt(context.data[plain]) : null;
        delete context.data[plain];
      }
    }
    return context;
  };
}

/**
 * After hook factory: decrypts encrypted column(s) back to plain fields.
 * When called with a provider (external/socket/REST), values are masked.
 * When called internally (no provider), values are plaintext.
 * fieldMap: { plainField: 'encrypted_column_name', ... }
 */
export function decryptFields(fieldMap) {
  return (context) => {
    const isExternal = !!context.params.provider;
    const processRecord = (record) => {
      for (const [plain, encrypted] of Object.entries(fieldMap)) {
        if (record[encrypted]) {
          try {
            const raw = decrypt(record[encrypted]);
            record[plain] = isExternal ? maskValue(raw) : raw;
          } catch {
            record[plain] = null;
          }
        } else {
          record[plain] = null;
        }
        delete record[encrypted];
      }
      return record;
    };
    if (Array.isArray(context.result)) {
      context.result = context.result.map(processRecord);
    } else if (context.result?.data) {
      context.result.data = context.result.data.map(processRecord);
    } else if (context.result) {
      context.result = processRecord(context.result);
    }
    return context;
  };
}

export async function requireUser(context) {
  if (context.params.provider && !context.params.user?.id) {
    throw new NotAuthenticated('Not authenticated');
  }
  return context;
}

/** External calls only: requires an authenticated admin (SQLite admin 0/1 → boolean). */
export async function requireAdmin(context) {
  if (!context.params.provider) return context;
  if (!context.params.user?.id) {
    throw new NotAuthenticated('Not authenticated');
  }
  if (!context.params.user?.admin) {
    throw new Forbidden('Admin required');
  }
  return context;
}

/** External calls only: requires the instance owner (SQLite owner 0/1 → boolean). */
export async function requireOwner(context) {
  if (!context.params.provider) return context;
  if (!context.params.user?.id) {
    throw new NotAuthenticated('Not authenticated');
  }
  if (!context.params.user?.owner) {
    throw new Forbidden('Owner required');
  }
  return context;
}

function invalidRecordId(recordId) {
  if (recordId == null || recordId === '') return true;
  if (typeof recordId === 'number') return !Number.isFinite(recordId);
  if (typeof recordId === 'object') return true;
  return false;
}

/**
 * Before hook: the caller must own the row (`id` + `user_id`).
 * On success, clears `params.knex` so `@feathersjs/knex` post-patch `_findOrGet`
 * does not reuse the SELECT builder `scopeByUser` left behind.
 *
 * `allowInternal` (default true) returns immediately when there is no provider,
 * same as `requireAdmin` / `requireOwnSessionForWrite`. Pass `allowInternal: false`
 * when internal calls still need the ownership check, the stashed row, or the
 * `params.knex` clear (sessions, loops, skills, and the other record hooks).
 *
 * @param {object} [options]
 * @param {string} [options.table] Defaults to `context.service.options.name`.
 * @param {string} [options.notFoundMessage]
 * @param {string} [options.stashParam] When set, `context.params[stashParam] = row`.
 * @param {(context: object) => unknown} [options.idFrom] Defaults to `context.id`.
 * @param {boolean} [options.allowInternal]
 */
export function requireOwnRecord(options = {}) {
  const notFoundMessage = options.notFoundMessage ?? 'Not found';
  const stashParam = options.stashParam;
  const table = options.table;
  const idFrom = options.idFrom ?? ((ctx) => ctx.id);
  const allowInternal = options.allowInternal ?? true;

  return async function requireOwnRecordHook(context) {
    if (allowInternal && !context.params?.provider) return context;

    const recordId = await idFrom(context);
    if (invalidRecordId(recordId)) throw new NotFound(notFoundMessage);

    const userId = context.params.user?.id;
    if (userId == null) throw new NotFound(notFoundMessage);

    const tableName = table || context.service?.options?.name;
    if (!tableName) throw new NotFound(notFoundMessage);

    const row = await context.app
      .get('db')(tableName)
      .where({ id: recordId, user_id: userId })
      .first();
    if (!row) throw new NotFound(notFoundMessage);

    if (stashParam) context.params[stashParam] = row;
    delete context.params.knex;
    return context;
  };
}

export async function scopeByUser(context) {
  const userId = context.params.user?.id;
  if (context.method === 'create') {
    if (userId) context.data.user_id = userId;
    return context;
  }

  if (!userId) return context;

  const query = context.service.createQuery(context.params);
  context.params.knex = query.where('user_id', userId);
  return context;
}

export { scopeByAccessibleSession as scopeBySessionUser } from './shared-access.js';

/**
 * Strip every field but `fields` from external create/patch payloads.
 * Internal calls (no provider) keep the full payload.
 */
export function only(fields) {
  const allowedFields = new Set(fields);
  return async (context) => {
    // Feathers exposes the transport on params, not on the context itself.
    if (context.params?.provider && (context.method === 'create' || context.method === 'patch')) {
      for (const key in context.data) {
        if (!allowedFields.has(key)) {
          delete context.data[key];
        }
      }
    }
    return context;
  };
}

export async function disableExternal(context) {
  if (context.params?.provider) {
    throw new Forbidden('External access forbidden');
  }
  return context;
}
