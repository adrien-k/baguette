import { describe, it, expect } from 'vitest';
import { groupSessionsByIntegration, sessionListPromptPreview } from '../sessionListDisplay.js';

describe('sessionListPromptPreview', () => {
  it('prefers pr_description over initial_prompt', () => {
    const preview = sessionListPromptPreview({
      pr_description: '## Summary\n- Ship it',
      initial_prompt: 'Original ask',
    });
    expect(preview).toContain('Summary');
    expect(preview).not.toContain('Original');
  });

  it('falls back to initial_prompt when description is empty', () => {
    expect(
      sessionListPromptPreview({
        pr_description: '   ',
        initial_prompt: 'Original ask',
      })
    ).toBe('Original ask');
  });

  it('drops image placeholders from the plain-text preview', () => {
    const preview = sessionListPromptPreview({
      pr_description: 'Dark/light parity\n\n{{image:abc-def}}',
    });
    expect(preview).toContain('Dark/light parity');
    expect(preview).not.toContain('{{image:');
  });
});

describe('groupSessionsByIntegration', () => {
  it('clusters integration sessions at their first occurrence', () => {
    const slackA = { id: 1, integration_id: 7, label: 'Slack A' };
    const repo = { id: 2, integration_id: null, label: 'Repo' };
    const slackB = { id: 3, integration_id: 7, label: 'Slack B' };
    const telegram = { id: 4, integration_id: 9, label: 'Telegram' };
    const global = { id: 5, integration_id: null, is_global: true, label: 'Global' };

    expect(groupSessionsByIntegration([slackA, repo, slackB, telegram, global])).toEqual([
      { type: 'integration', integrationId: 7, sessions: [slackA, slackB] },
      { type: 'session', session: repo },
      { type: 'integration', integrationId: 9, sessions: [telegram] },
      { type: 'session', session: global },
    ]);
  });
});
