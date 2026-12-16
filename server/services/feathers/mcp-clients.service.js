import crypto from 'crypto';
import { KnexService } from '@feathersjs/knex';
import { BadRequest, Forbidden, NotFound } from 'feathers/errors';
import { encrypt } from '../../lib/encrypt.js';
import { MCP_HTTP_ENDPOINT, DEFAULT_PAGINATE } from '../../config.js';
import { requireUser } from './hooks.js';

const WRITE_FIELDS = ['label', 'allowed_repo_ids', 'read_only'];

function parsePositiveInt(value) {
  if (typeof value === 'boolean' || value === null || value === '' || value === undefined) {
    return null;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

export function normalizeAllowedRepoIds(value) {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    throw new BadRequest('allowed_repo_ids must be an array of repo IDs or null');
  }
  const seen = new Set();
  for (const item of value) {
    const id = parsePositiveInt(item);
    if (id === null) {
      throw new BadRequest('allowed_repo_ids must contain positive integer repo IDs');
    }
    seen.add(id);
  }
  return [...seen];
}

export function assertMcpClientLabel(raw) {
  const label = String(raw ?? '').trim();
  if (!label) throw new BadRequest('label is required');
  if (label.length > 80) throw new BadRequest('label must be 80 characters or fewer');
  return label;
}

export function generateMcpClientToken() {
  return `bgmcp_${crypto.randomBytes(32).toString('base64url')}`;
}

function parseAllowedRepoIdsJson(raw) {
  if (raw == null || raw === '') return null;
  if (Array.isArray(raw)) return normalizeAllowedRepoIds(raw);
  if (typeof raw !== 'string') return null;
  try {
    return normalizeAllowedRepoIds(JSON.parse(raw));
  } catch {
    return null;
  }
}

function isRevealedToken(value) {
  return typeof value === 'string' && value.startsWith('bgmcp_') && value.length > 20;
}

function presentExternal(row) {
  if (!row) return row;
  const revealed = isRevealedToken(row.token) ? row.token : null;
  return {
    id: row.id,
    user_id: row.user_id,
    label: row.label,
    allowed_repo_ids: parseAllowedRepoIdsJson(row.allowed_repo_ids_json),
    read_only: !!row.read_only,
    token_configured: Boolean(row.token_encrypted || revealed),
    token: revealed,
    endpoint: MCP_HTTP_ENDPOINT,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(row.message ? { message: row.message } : {}),
  };
}

function presentResult(context) {
  if (!context.params.provider) {
    const presentInternal = (row) => {
      if (!row) return row;
      return {
        ...row,
        allowed_repo_ids: parseAllowedRepoIdsJson(row.allowed_repo_ids_json),
        read_only: !!row.read_only,
        token_configured: Boolean(row.token_encrypted),
        endpoint: MCP_HTTP_ENDPOINT,
      };
    };
    const result = context.result;
    if (result?.data) context.result = { ...result, data: result.data.map(presentInternal) };
    else if (Array.isArray(result)) context.result = result.map(presentInternal);
    else if (result) context.result = presentInternal(result);
    return context;
  }
  const present = (row) => presentExternal(row);
  const result = context.result;
  if (result?.data) context.result = { ...result, data: result.data.map(present) };
  else if (Array.isArray(result)) context.result = result.map(present);
  else if (result) context.result = present(result);
  return context;
}

function validateWrite(context) {
  const data = context.data || {};
  for (const key of Object.keys(data)) {
    if (!WRITE_FIELDS.includes(key)) delete data[key];
  }
  if (context.method === 'create') {
    data.label = assertMcpClientLabel(data.label);
    if (data.allowed_repo_ids !== undefined) {
      data.allowed_repo_ids_json = serializeAllowed(data.allowed_repo_ids);
      delete data.allowed_repo_ids;
    } else {
      data.allowed_repo_ids_json = null;
    }
    data.read_only = data.read_only ? 1 : 0;
  } else {
    if (data.label !== undefined) data.label = assertMcpClientLabel(data.label);
    if (data.allowed_repo_ids !== undefined) {
      data.allowed_repo_ids_json = serializeAllowed(data.allowed_repo_ids);
      delete data.allowed_repo_ids;
    }
    if (data.read_only !== undefined) data.read_only = data.read_only ? 1 : 0;
  }
  data.updated_at = new Date().toISOString();
  if (context.method === 'create') data.created_at = data.updated_at;
  return context;
}

function serializeAllowed(value) {
  const ids = normalizeAllowedRepoIds(value);
  return ids == null ? null : JSON.stringify(ids);
}

async function ensureUniqueLabel(context) {
  if (context.data.label === undefined) return context;
  const userId = context.params.user?.id;
  const db = context.service.options.Model;
  let query = db('user_mcp_clients')
    .where({ user_id: userId })
    .whereRaw('LOWER(label) = ?', [context.data.label.toLowerCase()]);
  if (context.method === 'patch') query = query.whereNot('id', context.id);
  const existing = await query.first();
  if (existing) throw new BadRequest(`Label "${context.data.label}" is already in use`);
  return context;
}

class McpClientsService extends KnexService {
  setup(app) {
    this.app = app;
  }

  async _ownedRow(id, userId) {
    if (!userId) throw new Forbidden('Not authenticated');
    const row = await this.options
      .Model('user_mcp_clients')
      .where({ id: Number(id), user_id: userId })
      .first();
    if (!row) throw new NotFound('MCP client not found');
    return row;
  }

  async find(params) {
    const userId = params.user?.id;
    if (!userId) throw new Forbidden('Not authenticated');
    const rows = await this.options
      .Model('user_mcp_clients')
      .where({ user_id: userId })
      .orderBy('label', 'asc');
    return { data: rows, total: rows.length, limit: rows.length, skip: 0 };
  }

  async get(id, params) {
    return this._ownedRow(id, params.user?.id);
  }

  async create(data, params) {
    const userId = params.user?.id;
    if (!userId) throw new Forbidden('Not authenticated');
    const token = generateMcpClientToken();
    const row = {
      ...data,
      user_id: userId,
      token_encrypted: encrypt(token),
    };
    const [id] = await this.options.Model('user_mcp_clients').insert(row);
    const created = await this.options.Model('user_mcp_clients').where({ id }).first();
    return {
      ...created,
      token,
      endpoint: MCP_HTTP_ENDPOINT,
      message:
        'Copy this token now — it will not be shown again. Use Authorization: Bearer <token> when connecting MCP clients.',
    };
  }

  async patch(id, data, params) {
    await this._ownedRow(id, params.user?.id);
    return super.patch(id, data, params);
  }

  async remove(id, params) {
    const row = await this._ownedRow(id, params.user?.id);
    await this.options.Model('user_mcp_clients').where({ id: row.id }).delete();
    return row;
  }

  async generateToken(_data, params) {
    const id = _data?.id ?? params?.query?.id;
    const row = await this._ownedRow(id, params.user?.id);
    const token = generateMcpClientToken();
    const updated_at = new Date().toISOString();
    await this.options
      .Model('user_mcp_clients')
      .where({ id: row.id })
      .update({ token_encrypted: encrypt(token), updated_at });
    return {
      id: row.id,
      token,
      endpoint: MCP_HTTP_ENDPOINT,
      message:
        'Copy this token now — it will not be shown again. Use Authorization: Bearer <token> when connecting MCP clients.',
    };
  }
}

const mcpClientHooks = {
  before: {
    all: [requireUser],
    create: [validateWrite, ensureUniqueLabel],
    patch: [validateWrite, ensureUniqueLabel],
  },
  after: {
    find: [presentResult],
    get: [presentResult],
    create: [presentResult],
    patch: [presentResult],
    remove: [presentResult],
  },
};

export function registerMcpClientsService(app, path = 'mcp-clients') {
  const options = {
    Model: app.get('db'),
    name: 'user_mcp_clients',
    id: 'id',
    paginate: DEFAULT_PAGINATE,
  };
  const service = new McpClientsService(options);
  service.setup(app);
  app.use(path, service, {
    methods: ['find', 'get', 'create', 'patch', 'remove', 'generateToken'],
  });
  app.service(path).hooks(mcpClientHooks);
}
