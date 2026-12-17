import { describe, it, expect } from 'vitest';
import {
  SLACK_RECOMMENDED_BOT_EVENTS,
  SLACK_REQUIRED_BOT_SCOPES,
  buildSlackCreateAppUrl,
  buildSlackManifestYaml,
  normalizeSlackManifestAppName,
} from '../slack-manifest.js';

describe('slack-manifest', () => {
  it('normalizes app names safely for YAML and Slack limits', () => {
    expect(normalizeSlackManifestAppName('  my-bot \n "test" ')).toBe('my-bot test');
    expect(normalizeSlackManifestAppName('')).toBe('baguette');
    expect(normalizeSlackManifestAppName('a'.repeat(50))).toHaveLength(35);
  });

  it('includes Socket Mode, Interactivity, required scopes, and bot events in YAML', () => {
    const yaml = buildSlackManifestYaml('team-bot');
    expect(yaml).toContain('name: "team-bot"');
    expect(yaml).toContain('socket_mode_enabled: true');
    expect(yaml).toContain('is_enabled: true');
    expect(yaml).toContain('assistant_view:');
    expect(yaml).toContain('messages_tab_enabled: true');
    for (const scope of SLACK_REQUIRED_BOT_SCOPES) {
      expect(yaml).toContain(`- ${scope}`);
    }
    for (const event of SLACK_RECOMMENDED_BOT_EVENTS) {
      expect(yaml).toContain(`- ${event}`);
    }
  });

  it('builds a valid Slack new-app manifest URL', () => {
    const url = new URL(buildSlackCreateAppUrl('baguette'));
    expect(url.origin + url.pathname).toBe('https://api.slack.com/apps');
    expect(url.searchParams.get('new_app')).toBe('1');
    expect(url.searchParams.get('manifest_yaml')).toContain('socket_mode_enabled: true');
  });
});
