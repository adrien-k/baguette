import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { feathers } from 'feathers';
import { createTestDb, insertTestSession, getPrimaryBuilderAgentId } from '../../test-utils/db.js';
import { registerMessagesService } from '../feathers/messages.service.js';
import { registerSessionsService } from '../feathers/sessions.service.js';
import { registerAgentsService } from '../feathers/agents.service.js';
import { registerSessionFilesService } from '../feathers/session-files.service.js';
import { registerQueuedMessagesService } from '../feathers/queued-messages.service.js';
import { useClaudeAgentStub } from '../../test-utils/agent-sdks.js';
import {
  decodeInitialFileToBytes,
  linkSessionFilesToOriginMessage,
  persistInitialFilesAsSessionFiles,
} from '../session-file-from-message.js';
import { sessionFileDiskPath } from '../session-home.js';
import { extractUserTextFromUserPayload } from '../../../shared/user-message-content.js';

const filesDirCfg = vi.hoisted(() => ({ dataDir: '', filesDir: '' }));

vi.mock('../../config.js', async (importOriginal) => {
  const actual = await importOriginal();
  filesDirCfg.dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bag-session-file-msg-'));
  filesDirCfg.filesDir = path.join(filesDirCfg.dataDir, 'session-files');
  fs.mkdirSync(filesDirCfg.filesDir, { recursive: true });
  return {
    ...actual,
    DATA_DIR: filesDirCfg.dataDir,
    SESSION_FILES_DIR: filesDirCfg.filesDir,
    resolveDataDirRelativePath: (p) => {
      if (p == null || p === '') return p;
      if (path.isAbsolute(p)) return path.resolve(p);
      return path.join(filesDirCfg.dataDir, p);
    },
  };
});

vi.mock('../baguette-config.js', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    loadBaguetteConfig: vi.fn().mockResolvedValue(null),
  };
});

const db = createTestDb();

describe('decodeInitialFileToBytes', () => {
  it('decodes filename + base64 data', () => {
    const decoded = decodeInitialFileToBytes({
      filename: 'hello.txt',
      mime_type: 'text/plain',
      data: Buffer.from('hello').toString('base64'),
    });
    expect(decoded.filename).toBe('hello.txt');
    expect(decoded.mime_type).toBe('text/plain');
    expect(decoded.bytes.toString('utf8')).toBe('hello');
  });

  it('decodes a legacy image content block', () => {
    const decoded = decodeInitialFileToBytes({
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: Buffer.from('PNG').toString('base64'),
      },
    });
    expect(decoded.filename).toBe('image');
    expect(decoded.mime_type).toBe('image/png');
    expect(decoded.bytes.toString('utf8')).toBe('PNG');
  });
});

describe('persist attachments as session files and link origin', () => {
  let app;
  let userId;
  let sessionId;

  beforeAll(() => {
    app = feathers();
    app.set('db', db);
    registerSessionsService(app);
    registerAgentsService(app);
    registerSessionFilesService(app);
    useClaudeAgentStub(app, { onMessageCreated: vi.fn().mockResolvedValue(undefined) }, [
      'onMessageCreated',
    ]);
    registerQueuedMessagesService(app);
    registerMessagesService(app);
  });

  afterAll(() => {
    fs.rmSync(filesDirCfg.dataDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await db('session_files').del();
    await db('session_messages').del();
    await db('sessions').del();
    await db('users').del();

    [userId] = await db('users').insert({
      username: 'owner',
      status: 'approved',
      created_at: new Date().toISOString(),
    });
    sessionId = await insertTestSession(db, {
      user_id: userId,
      label: 'Files',
      repo_full_name: 'acme/app',
      base_branch: 'main',
      initial_prompt: 'test',
      status: 'stopped',
    });
    await app.setup();
  });

  it('stores initial files and links them when the user message is created', async () => {
    const user = await db('users').where({ id: userId }).first();
    const blocks = await persistInitialFilesAsSessionFiles(
      app,
      sessionId,
      [
        {
          filename: 'notes.txt',
          mime_type: 'text/plain',
          data: Buffer.from('hello notes').toString('base64'),
        },
      ],
      user
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0].session_file_id).toBeTruthy();

    const agentId = await getPrimaryBuilderAgentId(db, sessionId);
    const created = await app.service('messages').create(
      {
        session_id: sessionId,
        type: 'user',
        agent_id: agentId,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({
          type: 'user',
          content: [{ type: 'text', text: 'Please read this' }, blocks[0]],
        }),
      },
      { user }
    );

    const row = await db('session_files').where({ id: blocks[0].session_file_id }).first();
    expect(row.origin_message_id).toBe(created.id);
    expect(row.filename).toBe('notes.txt');
    expect(row.source).toBe('user');

    const session = await db('sessions').where({ id: sessionId }).first();
    const diskPath = sessionFileDiskPath(session, row.file_slug);
    expect(fs.readFileSync(diskPath, 'utf8')).toBe('hello notes');

    const parsed = JSON.parse(created.message_json);
    const agentText = extractUserTextFromUserPayload(parsed);
    expect(agentText).toContain('Please read this');
    expect(agentText).toContain(`session file id ${row.id}`);
    expect(agentText).toContain('ListSessionFiles');
  });

  it('links remaining files when one session_file id is missing', async () => {
    const user = await db('users').where({ id: userId }).first();
    const blocks = await persistInitialFilesAsSessionFiles(
      app,
      sessionId,
      [
        {
          filename: 'keep.txt',
          mime_type: 'text/plain',
          data: Buffer.from('keep').toString('base64'),
        },
        {
          filename: 'drop.txt',
          mime_type: 'text/plain',
          data: Buffer.from('drop').toString('base64'),
        },
      ],
      user
    );
    expect(blocks).toHaveLength(2);
    await app.service('session-files').remove(blocks[1].session_file_id, { user });

    const agentId = await getPrimaryBuilderAgentId(db, sessionId);
    const created = await app.service('messages').create(
      {
        session_id: sessionId,
        type: 'user',
        agent_id: agentId,
        agent_sdk: 'claude',
        model: 'sonnet',
        message_json: JSON.stringify({ type: 'user', content: 'hi' }),
      },
      { user }
    );

    await linkSessionFilesToOriginMessage(app, {
      sessionId,
      messageId: created.id,
      fileIds: [blocks[1].session_file_id, blocks[0].session_file_id],
      user,
    });

    const kept = await db('session_files').where({ id: blocks[0].session_file_id }).first();
    expect(kept.origin_message_id).toBe(created.id);
  });
});
