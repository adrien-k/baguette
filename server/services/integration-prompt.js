import loadPrompt from '../prompts/loadPrompt.js';
import {
  loadIntegrationMetadataForSession,
  resolveAllowedReposForSession,
} from './mcp/lib/integration-repo-access.js';
import { parseIntegrationContext } from './mcp/lib/telegram.js';

function formatTelegramSenderHint(context) {
  if (!context || typeof context !== 'object') return '';
  const parts = [];
  if (context.message_thread_id != null && context.message_thread_id !== '') {
    parts.push(`topic ${context.message_thread_id}`);
  }
  const username = context.from_username || context.username;
  const displayName = context.from_name || context.from_first_name || context.first_name;
  if (displayName && username) {
    parts.push(`from ${displayName} (@${username})`);
  } else if (username) {
    parts.push(`from @${username}`);
  } else if (displayName) {
    parts.push(`from ${displayName}`);
  }
  if (!parts.length) return '';
  return `, ${parts.join(', ')}`;
}

function formatAllowedReposSection(allowedRepos) {
  if (allowedRepos == null) return '';
  if (!allowedRepos.length) {
    return [
      '## Repository restrictions',
      '',
      'No repositories are currently enabled for this integration.',
      '',
      '**CRITICAL:** Do **not** list, read, inspect, search, or operate on any repository directory under `repos_path`, and do **not** create repository sessions until repositories are enabled in Settings → Integrations.',
    ].join('\n');
  }

  const lines = allowedRepos.map((repo) => {
    const folder = repo.stripped_name || String(repo.full_name || '').replaceAll('/', '-');
    return `- \`${repo.full_name}\` (id: \`${repo.id}\`) — folder under \`repos_path\`: \`${folder}\``;
  });

  return [
    '## Repository restrictions',
    '',
    'This integration is restricted to **only** the following repositories:',
    '',
    ...lines,
    '',
    '**CRITICAL:** You may inspect, reference, search, and spawn child sessions (`CreateSession`) **only** for the repositories listed above. Do **not** list, read, inspect, search, or operate on any other repository folder under `repos_path` or any session/loop belonging to other repositories.',
  ].join('\n');
}

async function buildTelegramIntegrationPromptSection(sessionRow, metadata) {
  if (!metadata || metadata.type !== 'telegram') return '';

  const context = parseIntegrationContext(sessionRow.integration_context_json);
  const telegramChatId = metadata.chat_id != null ? String(metadata.chat_id) : 'unknown';
  const telegramSenderHint = formatTelegramSenderHint(context);

  const rendered = await loadPrompt('telegram-prompt', {
    integration_name: metadata.name,
    telegram_chat_id: telegramChatId,
    telegram_sender_hint: telegramSenderHint,
  });
  return rendered.trimEnd();
}

const INTEGRATION_PROMPT_BUILDERS = {
  slack: async () => (await loadPrompt('slack-global-session-prompt', {})).trimEnd(),
  telegram: (sessionRow, metadata) => buildTelegramIntegrationPromptSection(sessionRow, metadata),
};

/**
 * Resolve integration repo-restriction state and any integration-specific prompt
 * section for a global session.
 */
export async function buildGlobalIntegrationPrompt(db, sessionRow) {
  const integrationMetadata =
    sessionRow?.integration_id != null && db
      ? await loadIntegrationMetadataForSession(db, sessionRow)
      : null;

  const integrationType =
    integrationMetadata?.type ??
    parseIntegrationContext(sessionRow?.integration_context_json)?.type ??
    null;

  const buildSection = integrationType ? INTEGRATION_PROMPT_BUILDERS[integrationType] : null;
  const parts = [];
  if (buildSection) {
    const typeSection = await buildSection(sessionRow, integrationMetadata);
    if (typeSection) parts.push(typeSection);
  }

  const hasRestrictedRepos = integrationMetadata?.allowed_repos != null;
  if (hasRestrictedRepos) {
    const allowedRepos = await resolveAllowedReposForSession(db, sessionRow);
    const allowedReposSection = formatAllowedReposSection(
      allowedRepos ?? integrationMetadata.allowed_repos
    );
    if (allowedReposSection) parts.push(allowedReposSection);
  }

  return {
    hasRestrictedRepos,
    section: parts.join('\n\n'),
  };
}
