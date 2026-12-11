import { describe, it, expect } from 'vitest';
import {
  GITHUB_REF_WORD_JOINER,
  escapeGithubHashRefs,
  unescapeGithubHashRefs,
} from '../agent-display-title.js';

describe('escapeGithubHashRefs', () => {
  it('inserts a word joiner after hash before digits', () => {
    expect(escapeGithubHashRefs('Fixes #42 and #7')).toBe(
      `Fixes #${GITHUB_REF_WORD_JOINER}42 and #${GITHUB_REF_WORD_JOINER}7`
    );
  });

  it('does not double-escape or touch markdown headings', () => {
    const once = `Ref #${GITHUB_REF_WORD_JOINER}1`;
    expect(escapeGithubHashRefs(once)).toBe(once);
    expect(escapeGithubHashRefs('## Summary')).toBe('## Summary');
  });

  it('passes through empty values', () => {
    expect(escapeGithubHashRefs('')).toBe('');
    expect(escapeGithubHashRefs(null)).toBe('');
  });

  it('does not escape hash refs inside fenced or inline code', () => {
    expect(escapeGithubHashRefs('Use `#12` for the id')).toBe('Use `#12` for the id');
    expect(escapeGithubHashRefs('```js\nconst x = 1; // #99\n```')).toBe(
      '```js\nconst x = 1; // #99\n```'
    );
  });

  it('escapes refs outside code while leaving headings and code alone', () => {
    const input = [
      '## Why',
      '',
      'Session issue #12 is unrelated to PR `#34`.',
      '',
      '```',
      '#56',
      '```',
    ].join('\n');
    const expected = [
      '## Why',
      '',
      `Session issue #${GITHUB_REF_WORD_JOINER}12 is unrelated to PR \`#34\`.`,
      '',
      '```',
      '#56',
      '```',
    ].join('\n');
    expect(escapeGithubHashRefs(input)).toBe(expected);
  });

  it('preserves replace substitution markers inside stashed code', () => {
    expect(escapeGithubHashRefs('```\nfoo.$&bar\n```')).toBe('```\nfoo.$&bar\n```');
    expect(escapeGithubHashRefs('```\ncost = $$amount\n```')).toBe('```\ncost = $$amount\n```');
    expect(escapeGithubHashRefs('```\na$`b\n```')).toBe('```\na$`b\n```');
    expect(escapeGithubHashRefs('Code: `$&` and `$$`')).toBe('Code: `$&` and `$$`');
  });
});

describe('unescapeGithubHashRefs', () => {
  it('removes word joiners GitHub footers use', () => {
    expect(unescapeGithubHashRefs(`#${GITHUB_REF_WORD_JOINER}3 Builder`)).toBe('#3 Builder');
  });

  it('round-trips with escapeGithubHashRefs', () => {
    const raw = '- Closes #99\n- See also #100';
    expect(unescapeGithubHashRefs(escapeGithubHashRefs(raw))).toBe(raw);
  });
});
