/**
 * Shared Slack App Manifest constants and YAML builder for one-click app creation
 * and bot scope validation.
 */

export const SLACK_REQUIRED_BOT_SCOPES = [
  'app_mentions:read',
  'users:read',
  'files:read',
  'chat:write',
  'assistant:write',
  'channels:read',
  'groups:read',
  'channels:history',
  'groups:history',
];

export const SLACK_RECOMMENDED_BOT_EVENTS = [
  'app_mention',
  'message.channels',
  'message.groups',
  'agent_session_stopped',
];

export const DEFAULT_SLACK_APP_NAME = 'baguette';

/**
 * Sanitizes a user-provided app name for Slack's manifest display_information.name
 * (non-empty, max 35 chars, no newlines/quotes that would break YAML).
 */
export function normalizeSlackManifestAppName(name) {
  const cleaned =
    typeof name === 'string'
      ? name
          .replace(/[\r\n"\\]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 35)
      : '';
  return cleaned || DEFAULT_SLACK_APP_NAME;
}

/**
 * Builds a Slack App Manifest YAML pre-configured for Socket Mode, Interactivity,
 * Agents & AI Apps, required bot scopes, and bot events.
 */
export function buildSlackManifestYaml(appName = DEFAULT_SLACK_APP_NAME) {
  const safeName = normalizeSlackManifestAppName(appName);
  const scopesYaml = SLACK_REQUIRED_BOT_SCOPES.map((s) => `      - ${s}`).join('\n');
  const eventsYaml = SLACK_RECOMMENDED_BOT_EVENTS.map((e) => `      - ${e}`).join('\n');

  return [
    'display_information:',
    `  name: "${safeName}"`,
    '  description: "Coding assistant for Baguette"',
    'features:',
    '  app_home:',
    '    home_tab_enabled: false',
    '    messages_tab_enabled: false',
    '    messages_tab_read_only_enabled: false',
    '  bot_user:',
    `    display_name: "${safeName}"`,
    '    always_online: true',
    '  assistant_view:',
    '    assistant_description: "Ask Baguette to start coding sessions and report back in this thread."',
    '    suggested_prompts: []',
    'oauth_config:',
    '  scopes:',
    '    bot:',
    scopesYaml,
    'settings:',
    '  event_subscriptions:',
    '    bot_events:',
    eventsYaml,
    '  interactivity:',
    '    is_enabled: true',
    '  org_deploy_enabled: false',
    '  socket_mode_enabled: true',
    '  token_rotation_enabled: false',
    '',
  ].join('\n');
}

/**
 * Returns a Slack URL that opens the "Create an app from a manifest" flow
 * pre-populated with Baguette's Socket Mode manifest.
 */
export function buildSlackCreateAppUrl(appName = DEFAULT_SLACK_APP_NAME) {
  const yaml = buildSlackManifestYaml(appName);
  return `https://api.slack.com/apps?new_app=1&manifest_yaml=${encodeURIComponent(yaml)}`;
}
