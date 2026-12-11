export function agentTypeLabel(agentType) {
  if (agentType === 'reviewer') return 'Reviewer';
  if (agentType === 'subagent') return 'Subagent';
  return 'Builder';
}

/** True when stored name is just the default type label (e.g. "Builder" / "builder"). */
export function agentNameMatchesType(name, agentType) {
  if (!name || !agentType) return false;
  const normalized = name.trim().toLowerCase();
  const type = agentType.trim().toLowerCase();
  const label = agentTypeLabel(agentType).toLowerCase();
  return normalized === type || normalized === label;
}

/** Primary label for lists and PR footers. */
export function agentDisplayTitle(agent) {
  if (!agent) return 'Agent';
  const typeLabel = agentTypeLabel(agent.agent_type);
  if (agentNameMatchesType(agent.name, agent.agent_type)) return typeLabel;
  const name = agent.name?.trim();
  return name || typeLabel;
}

/** U+2060 WORD JOINER — invisible; prevents GitHub/Telegram from treating `#N` as links/tags. */
export const GITHUB_REF_WORD_JOINER = '\u2060';

const GITHUB_HASH_REF_RE = /#(?!\u2060)(\d+)/g;
const GITHUB_ESCAPED_HASH_REF_RE = new RegExp(`#${GITHUB_REF_WORD_JOINER}(\\d+)`, 'g');

function escapeGithubHashRefsOutsideCode(text) {
  return text.replace(GITHUB_HASH_REF_RE, `#${GITHUB_REF_WORD_JOINER}$1`);
}

/**
 * Insert a word joiner after `#` before digits so `#N` refs are not autolinked (GitHub, Telegram).
 * Skips fenced code blocks and inline code spans.
 */
export function escapeGithubHashRefs(text) {
  if (text == null || text === '') return text ?? '';
  let s = String(text);
  const codeSlots = [];
  let tokenPrefix = '\uE000GH_SLOT_';
  while (s.includes(tokenPrefix)) {
    tokenPrefix = `${tokenPrefix}X_`;
  }
  const stashCode = (segment) => {
    const idx = codeSlots.length;
    codeSlots.push(segment);
    return `${tokenPrefix}${idx}@@`;
  };

  s = s.replace(/```[^\n]*\n([\s\S]*?)```/g, (whole) => stashCode(whole));
  s = s.replace(/`([^`\n]+)`/g, (whole) => stashCode(whole));
  s = escapeGithubHashRefsOutsideCode(s);
  for (let i = 0; i < codeSlots.length; i++) {
    const token = `${tokenPrefix}${i}@@`;
    const slot = codeSlots[i];
    s = s.replaceAll(token, () => slot);
  }
  return s;
}

/** Strip word joiners GitHub footers and descriptions use for escaped `#N` refs. */
export function unescapeGithubHashRefs(text) {
  if (text == null || text === '') return text ?? '';
  return String(text).replace(GITHUB_ESCAPED_HASH_REF_RE, '#$1');
}

function agentRefPrefix(agent, { github = false } = {}) {
  if (agent?.ref == null) return '';
  const ref = github ? `${GITHUB_REF_WORD_JOINER}${agent.ref}` : agent.ref;
  return `#${ref} `;
}

/** Display title with `#ref` prefix when present (disambiguates duplicate default names). */
export function agentAccessibleTitle(agent, options) {
  const title = agentDisplayTitle(agent);
  const prefix = agentRefPrefix(agent, options);
  return prefix ? `${prefix}${title}` : title;
}

/** Like `agentAccessibleTitle`, with a word joiner after `#` for GitHub markdown footers. */
export function agentAccessibleTitleForGithub(agent) {
  return agentAccessibleTitle(agent, { github: true });
}
