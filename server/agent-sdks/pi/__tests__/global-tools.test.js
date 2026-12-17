import { describe, it, expect } from 'vitest';
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { toolListToPiCustomTools } from '../adapt-tools.js';

describe('Pi global session tool filtering', () => {
  it('keeps Baguette customTools active while excluding write/shell built-ins', async () => {
    const cwd = process.cwd();
    const settingsManager = SettingsManager.inMemory();
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    });
    await resourceLoader.reload();

    const customTools = toolListToPiCustomTools([
      {
        name: 'ListMissingModelPrices',
        description: 'List models with no pricing configured',
        schema: {},
        handler: async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }),
      },
    ]);

    const { session } = await createAgentSession({
      cwd,
      resourceLoader,
      settingsManager,
      sessionManager: SessionManager.inMemory(cwd),
      customTools,
      tools: ['+grep', '+find', '+ls'],
      excludeTools: ['bash', 'edit', 'write', 'powershell'],
    });

    const active = session.getActiveToolNames();
    expect(active).toContain('read');
    expect(active).toContain('grep');
    expect(active).toContain('find');
    expect(active).toContain('ls');
    expect(active).toContain('ListMissingModelPrices');
    expect(active).not.toContain('bash');
    expect(active).not.toContain('edit');
    expect(active).not.toContain('write');
    expect(active).not.toContain('powershell');
  });
});
