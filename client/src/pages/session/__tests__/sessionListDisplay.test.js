import { describe, it, expect } from 'vitest';
import {
  groupSessionsByIntegration,
  sessionDisplayTitle,
  sessionListPromptPreview,
  summarizeIntegrationGroup,
} from '../sessionListDisplay.js';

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

describe('sessionDisplayTitle', () => {
  it('prefers label, then prompt preview, then scope fallback', () => {
    expect(sessionDisplayTitle({ label: 'Ship UX' })).toBe('Ship UX');
    expect(sessionDisplayTitle({ initial_prompt: 'Fix tests' })).toBe('Fix tests');
    expect(sessionDisplayTitle({ is_global: true })).toBe('Global session');
    expect(sessionDisplayTitle({ repo_full_name: 'acme/web' })).toBe('acme/web');
    expect(sessionDisplayTitle({})).toBe('Session');
  });
});

describe('summarizeIntegrationGroup', () => {
  it('rolls up running, awaiting, failed, unread, and latest title', () => {
    const summary = summarizeIntegrationGroup(
      [
        {
          id: 10,
          label: 'Latest thread',
          status: 'running',
          last_activity_at: '2026-12-17T12:00:00Z',
          last_viewed_at: '2026-12-17T11:00:00Z',
          agents: [{ id: 1, status: 'running' }],
        },
        {
          id: 11,
          label: 'Older thread',
          status: 'failed',
          last_activity_at: '2026-12-17T10:00:00Z',
          last_viewed_at: '2026-12-17T10:00:00Z',
        },
      ],
      { routeSessionId: null, suppressOpenSessionUnread: false }
    );

    expect(summary.count).toBe(2);
    expect(summary.runningCount).toBe(1);
    expect(summary.failedCount).toBe(1);
    expect(summary.hasUnread).toBe(true);
    expect(summary.latestTitle).toBe('Latest thread');
    expect(summary.allArchived).toBe(false);
  });

  it('suppresses unread when the only unread session is currently open', () => {
    const summary = summarizeIntegrationGroup(
      [
        {
          id: 10,
          label: 'Open thread',
          status: 'completed',
          last_activity_at: '2026-12-17T12:00:00Z',
          last_viewed_at: '2026-12-17T11:00:00Z',
        },
      ],
      { routeSessionId: 10, suppressOpenSessionUnread: true }
    );

    expect(summary.hasUnread).toBe(false);
  });
});
