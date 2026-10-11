import test from 'node:test';
import assert from 'node:assert/strict';
import { inline, renderLines, linePrefix, lineMarker, excerpt } from '../public/markdown.js';

// The live editor reads its text back from the DOM, so rendering must keep every character.
const textOf = (html) =>
  html
    .replace(/<br>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

test('every line renders with its exact source text kept in the markup', () => {
  const text = [
    '# 見出し',
    '- **太字** と *斜体* と ~~消し~~',
    '  - [x] 済み',
    '3. 番号',
    '> 引用 `<code>`',
    '---',
    '| a | b |',
    '```js',
    'let a = "<b>"',
    '```',
    '',
    '[リンク](https://example.com/?a=1&b=2)',
  ].join('\n');
  const lines = renderLines(text);
  assert.deepEqual(
    lines.map((l) => textOf(l.html)),
    text.split('\n'),
  );
  assert.deepEqual(
    lines.map((l) => l.cls),
    [
      'md-h1',
      'md-bullet',
      'md-todo done',
      'md-number',
      'md-quote',
      'md-hr',
      'md-tableline',
      'md-fence',
      'md-codeline',
      'md-fence',
      'md-empty',
      'md-text',
    ],
  );
  // Inside a fence nothing is treated as Markdown.
  assert.equal(lines[8].html, 'let a = &quot;&lt;b&gt;&quot;');
});

test('syntax is wrapped in marks so it can hide on lines without the caret', () => {
  assert.equal(
    inline('**太字**'),
    '<span class="md-mark">**</span><strong>太字</strong><span class="md-mark">**</span>',
  );
  assert.match(renderLines('## a')[0].html, /^<span class="md-mark">## <\/span>a$/);
  assert.match(
    renderLines('- [ ] a')[0].html,
    /md-todo-mark.*<input type="checkbox" class="md-check"/,
  );
  assert.equal(inline('<b>'), '&lt;b&gt;');
  assert.match(
    inline('[ok](https://x.y)'),
    /<span class="md-link" data-href="https:\/\/x.y">ok<\/span>/,
  );
  assert.equal(inline('[x](javascript:alert(1))'), '[x](javascript:alert(1))');
});

test('Enter carries list and quote markers to the next line', () => {
  assert.equal(linePrefix('- [x] done'), '- [ ] ');
  assert.equal(linePrefix('  3. item'), '  4. ');
  assert.equal(linePrefix('> quote'), '> ');
  assert.equal(linePrefix('# heading'), '');
  assert.equal(lineMarker('  - item'), '  - ');
  assert.equal(lineMarker('text'), '');
});

test('list rows preview the first line of text without Markdown syntax', () => {
  assert.equal(excerpt('\n---\n## **大事**な話\n本文'), '大事な話');
  assert.equal(excerpt('```\ncode\n```\n[リンク](https://x.y)'), 'リンク');
  assert.equal(excerpt(''), '');
  assert.equal(excerpt('あ'.repeat(200)).length, 141);
});
