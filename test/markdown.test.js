import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inline,
  renderLines,
  linePrefix,
  lineMarker,
  excerpt,
  parseImageAlt,
  imageAlt,
} from '../public/markdown.js';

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

test('images render after their kept source; only web and uploaded images are loaded', () => {
  const [uploaded, web, unsafe] = renderLines(
    '![猫](/api/images/abc-1)\n![](https://example.com/a.png)\n![x](javascript:alert(1))',
  );
  assert.match(uploaded.html, /<img class="md-img" data-src="\/api\/images\/abc-1" alt="猫"/);
  assert.equal(textOf(uploaded.html), '![猫](/api/images/abc-1)');
  assert.match(web.html, /data-src="https:\/\/example.com\/a.png"/);
  assert.doesNotMatch(unsafe.html, /<img/);
  assert.equal(excerpt('![](/api/images/a)\n本文 ![x](y) です'), '本文  です');
});

test('a URL alone on a line becomes a link card when cards are enabled', () => {
  const text = 'https://example.com/a?b=1&c=2\n文中の https://example.com はそのまま';
  const [card, sentence] = renderLines(text, { cards: true });
  assert.equal(card.cls, 'md-cardline');
  assert.match(
    card.html,
    /class="md-card md-widget" contenteditable="false" data-card="https:\/\/example.com\/a\?b=1&amp;c=2"/,
  );
  assert.equal(sentence.cls, 'md-text');
  assert.equal(renderLines(text)[0].cls, 'md-text');
});

test('image size and crop ride in the alt text and survive a round trip', () => {
  const cases = {
    '': { alt: '', width: 0, height: 0, ratio: '', pos: '' },
    '猫|400': { alt: '猫', width: 400, height: 0, ratio: '', pos: '' },
    '|h300|16:9|top': { alt: '', width: 0, height: 300, ratio: '16:9', pos: 'top' },
    'a|400x300|center': { alt: 'a', width: 400, height: 300, ratio: '', pos: '' },
    'a|b': { alt: 'a|b', width: 0, height: 0, ratio: '', pos: '' },
  };
  for (const [alt, spec] of Object.entries(cases)) {
    assert.deepEqual(parseImageAlt(alt), spec, alt);
    assert.deepEqual(parseImageAlt(imageAlt(spec)), spec, alt);
  }
  assert.equal(imageAlt({ alt: '', width: 500, ratio: '1:1', pos: 'left' }), '|500|1:1|left');
  assert.equal(imageAlt({ alt: '', width: 0, height: 0 }), '');
  const [line] = renderLines('![猫|400|16:9|top](/api/images/abc-1)');
  assert.match(line.html, /alt="猫" data-w="400" data-ratio="16:9" data-pos="top"/);
  assert.equal(textOf(line.html), '![猫|400|16:9|top](/api/images/abc-1)');
});
