import { describe, it, expect } from 'vitest';
import {
  escapeTelegramHtml,
  sanitizeTelegramHtml,
  markdownToPlainText,
  normalizeParseMode,
} from '../telegram-format.js';

describe('escapeTelegramHtml', () => {
  it('handles null, undefined, and non-string inputs', () => {
    expect(escapeTelegramHtml(null)).toBe('');
    expect(escapeTelegramHtml(undefined)).toBe('');
    expect(escapeTelegramHtml(123)).toBe('123');
  });

  it('escapes ampersands and angle brackets', () => {
    expect(escapeTelegramHtml('Tom & Jerry <friends>')).toBe('Tom &amp; Jerry &lt;friends&gt;');
  });
});

describe('sanitizeTelegramHtml', () => {
  it('handles null and undefined', () => {
    expect(sanitizeTelegramHtml(null)).toBe('');
    expect(sanitizeTelegramHtml(undefined)).toBe('');
  });

  it('preserves valid Telegram HTML tags while escaping naked & and invalid tags', () => {
    const input =
      '<b>Bold</b> & <i>italic</i> with <unknown> tag and x < 5 &amp; already escaped & <a href="https://example.com">link</a>';
    const output = sanitizeTelegramHtml(input);
    expect(output).toBe(
      '<b>Bold</b> &amp; <i>italic</i> with &lt;unknown&gt; tag and x &lt; 5 &amp; already escaped &amp; <a href="https://example.com">link</a>'
    );
  });

  it('preserves code and pre blocks', () => {
    const input = '<pre><code class="language-js">console.log(a < b && c > d);</code></pre>';
    const output = sanitizeTelegramHtml(input);
    expect(output).toContain('<pre><code class="language-js">');
    expect(output).toContain('</code></pre>');
  });

  it('escapes naked ampersands inside anchor href attributes', () => {
    const input = '<a href="https://example.com?a=1&b=2&amp;c=3">open</a>';
    expect(sanitizeTelegramHtml(input)).toBe(
      '<a href="https://example.com?a=1&amp;b=2&amp;c=3">open</a>'
    );
  });
});

describe('markdownToPlainText', () => {
  it('handles empty and null values', () => {
    expect(markdownToPlainText(null)).toBe('');
    expect(markdownToPlainText(undefined)).toBe('');
    expect(markdownToPlainText('')).toBe('');
  });

  it('strips bold, italic, and strikethrough delimiters', () => {
    expect(markdownToPlainText('*This chat*')).toBe('This chat');
    expect(markdownToPlainText('**Double bold** and _italic_')).toBe('Double bold and italic');
    expect(markdownToPlainText('***Triple*** and ~~strikethrough~~')).toBe(
      'Triple and strikethrough'
    );
  });

  it('strips headers and blockquotes', () => {
    const md = '# Title\n## Subtitle\n### Section\n> Quoted line\nRegular line';
    expect(markdownToPlainText(md)).toBe('Title\nSubtitle\nSection\nQuoted line\nRegular line');
  });

  it('converts markdown links and images', () => {
    const md =
      'Check [our docs](https://baguette.test/docs) or [https://example.com](https://example.com)';
    expect(markdownToPlainText(md)).toBe(
      'Check our docs (https://baguette.test/docs) or https://example.com'
    );

    const img = 'Diagram: ![Architecture](https://baguette.test/arch.png)';
    expect(markdownToPlainText(img)).toBe('Diagram: Architecture (https://baguette.test/arch.png)');
  });

  it('normalizes list bullets and removes code fences', () => {
    const md = [
      '* Item 1',
      '* Item 2',
      '- Item 3',
      '+ Item 4',
      '```json',
      '{ "status": "ok" }',
      '```',
    ].join('\n');

    expect(markdownToPlainText(md)).toBe(
      '• Item 1\n• Item 2\n• Item 3\n• Item 4\n{ "status": "ok" }'
    );
  });

  it('strips inline code backticks', () => {
    expect(markdownToPlainText('Run `pnpm test` in the worktree.')).toBe(
      'Run pnpm test in the worktree.'
    );
  });

  it('preserves snake_case identifiers, URLs with underscores, comparisons, and code generics', () => {
    expect(markdownToPlainText('Check integration_context_json and allowed_chat_ids')).toBe(
      'Check integration_context_json and allowed_chat_ids'
    );
    expect(markdownToPlainText('Visit https://example.com/my_path_here now')).toBe(
      'Visit https://example.com/my_path_here now'
    );
    expect(markdownToPlainText('Ensure a < b && c > d holds')).toBe('Ensure a < b && c > d holds');
    expect(
      markdownToPlainText(
        'Use `Array<string>` and ```ts\nconst x: Map<string, number> = a * b * c;\n```'
      )
    ).toBe('Use Array<string> and const x: Map<string, number> = a * b * c;');
  });
});

describe('normalizeParseMode', () => {
  it('normalizes HTML, MarkdownV2, and Markdown case-insensitively', () => {
    expect(normalizeParseMode('html')).toBe('HTML');
    expect(normalizeParseMode('HTML')).toBe('HTML');
    expect(normalizeParseMode('markdownv2')).toBe('MarkdownV2');
    expect(normalizeParseMode('MARKDOWN')).toBe('Markdown');
  });

  it('returns undefined for plain, none, text, unknown, null, or undefined', () => {
    expect(normalizeParseMode(null)).toBeUndefined();
    expect(normalizeParseMode(undefined)).toBeUndefined();
    expect(normalizeParseMode('')).toBeUndefined();
    expect(normalizeParseMode('plain')).toBeUndefined();
    expect(normalizeParseMode('none')).toBeUndefined();
    expect(normalizeParseMode('text')).toBeUndefined();
    expect(normalizeParseMode('invalid_mode')).toBeUndefined();
  });
});
