import { escapeHtml as esc } from './task-utils.js';

// Live preview, Obsidian style: every line is rendered from its own raw text, and the
// Markdown syntax stays in the DOM wrapped in .md-mark spans. CSS hides the marks on lines
// the caret is not on, so the editor's text content is always exactly the Markdown source.
const fence = /^\s*```/;
const listMarker = /^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)[.)] |> )/;

const mark = (text, cls = '') => `<span class="md-mark${cls ? ' ' + cls : ''}">${esc(text)}</span>`;
const safeUrl = (url) => (/^(https?:|mailto:)/i.test(url) ? url : '');
// Images are web images or ones uploaded to the backend (/api/images/<id>).
const safeImage = (url) =>
  /^https?:\/\//i.test(url) || /^\/api\/images\/[\w-]+$/.test(url) ? url : '';
// Size and crop ride in the alt text, Obsidian style: ![alt|400](src) sets the width,
// |h300 the height, |400x300 both; |16:9 crops to a ratio and |top (etc.) picks what to keep.
export const imagePositions = ['top', 'bottom', 'left', 'right', 'center'];
export function parseImageAlt(raw) {
  const [alt, ...tokens] = String(raw).split('|');
  const spec = { alt, width: 0, height: 0, ratio: '', pos: '' };
  for (const token of tokens) {
    const t = token.trim();
    let m;
    if ((m = t.match(/^(\d{1,4})x(\d{1,4})$/))) [spec.width, spec.height] = [+m[1], +m[2]];
    else if (/^\d{1,4}$/.test(t)) spec.width = +t;
    else if ((m = t.match(/^h(\d{1,4})$/))) spec.height = +m[1];
    else if ((m = t.match(/^(\d{1,3}(?:\.\d{1,2})?):(\d{1,3}(?:\.\d{1,2})?)$/)) && +m[1] && +m[2])
      spec.ratio = t;
    else if (imagePositions.includes(t)) spec.pos = t === 'center' ? '' : t;
    // Anything else was part of the alt text after all.
    else spec.alt += '|' + token;
  }
  return spec;
}
export function imageAlt({ alt = '', width, height, ratio, pos }) {
  const size =
    width && height ? `${width}x${height}` : width ? String(width) : height ? 'h' + height : '';
  return [alt.replace(/[[\]]/g, ''), size, ratio, pos]
    .filter((t, i) => i === 0 || t)
    .join('|')
    .replace(/^\|?$/, '');
}
// A line holding nothing but a URL is shown as a link card.
const cardLine = /^\s*(https?:\/\/[^\s<>"]+)\s*$/i;

const inlinePattern =
  /(`+)([^`]+?)\1|\*\*(?=\S)(.+?)\*\*|__(?=\S)(.+?)__|~~(?=\S)(.+?)~~|(?<![*\w])\*(?=[^\s*])(.+?)\*|(?<![_\w])_(?=[^\s_])(.+?)_(?!\w)|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function inline(text) {
  let html = '';
  let last = 0;
  for (const m of text.matchAll(inlinePattern)) {
    html += esc(text.slice(last, m.index));
    last = m.index + m[0].length;
    const [whole, ticks, code, bold, bold2, strike, em, em2, alt, src, label, url] = m;
    if (ticks) html += `${mark(ticks)}<code>${esc(code)}</code>${mark(ticks)}`;
    else if (bold || bold2)
      html += `${mark(whole.slice(0, 2))}<strong>${inline(bold || bold2)}</strong>${mark(whole.slice(0, 2))}`;
    else if (strike) html += `${mark('~~')}<del>${inline(strike)}</del>${mark('~~')}`;
    else if (em || em2) html += `${mark(whole[0])}<em>${inline(em || em2)}</em>${mark(whole[0])}`;
    else if (src !== undefined) {
      // The figure has no text, so the line's text stays exactly its Markdown source.
      const image = safeImage(src);
      const spec = parseImageAlt(alt);
      const data = [
        ['w', spec.width],
        ['h', spec.height],
        ['ratio', spec.ratio],
        ['pos', spec.pos],
      ]
        .filter(([, v]) => v)
        .map(([k, v]) => ` data-${k}="${esc(v)}"`)
        .join('');
      html += image
        ? `${mark(whole, 'md-image-src')}<span class="md-figure md-widget" contenteditable="false" data-md="${esc(whole)}"><img class="md-img" data-src="${esc(image)}" alt="${esc(spec.alt)}"${data} draggable="false"><span class="md-resize" aria-hidden="true"></span></span>`
        : esc(whole);
    } else {
      const href = safeUrl(url);
      html += href
        ? `${mark('[')}<span class="md-link" data-href="${esc(href)}">${inline(label)}</span>${mark(`](${url})`)}`
        : esc(whole);
    }
  }
  return html + esc(text.slice(last));
}

function tableRow(line) {
  return line
    .split(/(\|)/)
    .map((part) => (part === '|' ? mark('|', 'md-pipe') : inline(part)))
    .join('');
}

// Returns { cls, html } for every line. Code fences need context, so lines go in together.
export function renderLines(text, { cards = false } = {}) {
  let inCode = false;
  return String(text)
    .split('\n')
    .map((line) => {
      if (fence.test(line)) {
        inCode = !inCode;
        return { cls: 'md-fence', html: esc(line) || '<br>' };
      }
      if (inCode) return { cls: 'md-codeline', html: esc(line) || '<br>' };
      if (!line) return { cls: 'md-empty', html: '<br>' };
      const card = cards && line.match(cardLine);
      if (card)
        return {
          cls: 'md-cardline',
          html: `<span class="md-link md-card-url" data-href="${esc(card[1])}">${esc(line)}</span><span class="md-card md-widget" contenteditable="false" data-card="${esc(card[1])}"></span>`,
        };
      const heading = line.match(/^(#{1,6}) /);
      if (heading)
        return {
          cls: 'md-h' + Math.min(heading[1].length, 3),
          html: mark(heading[0]) + inline(line.slice(heading[0].length)),
        };
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) return { cls: 'md-hr', html: mark(line) };
      if (/^\s*\|/.test(line)) return { cls: 'md-tableline', html: tableRow(line) };
      const list = line.match(listMarker);
      if (list) {
        const [whole, indent, marker, number] = list;
        const rest = inline(line.slice(whole.length));
        const pad = indent ? `<span class="md-indent">${esc(indent)}</span>` : '';
        if (marker.startsWith('>')) return { cls: 'md-quote', html: pad + mark(marker) + rest };
        if (number)
          return {
            cls: 'md-number',
            html: pad + `<span class="md-num">${esc(marker)}</span>` + rest,
          };
        if (marker.includes('[')) {
          const done = /\[[xX]\]/.test(marker);
          return {
            cls: 'md-todo' + (done ? ' done' : ''),
            html:
              pad +
              mark(marker, 'md-todo-mark') +
              `<input type="checkbox" class="md-check" contenteditable="false" tabindex="-1" ${done ? 'checked' : ''}>` +
              rest,
          };
        }
        return { cls: 'md-bullet', html: pad + mark(marker, 'md-bullet-mark') + rest };
      }
      return { cls: 'md-text', html: inline(line) };
    });
}

// The list or quote marker Enter carries over to the next line ('' when there is none).
export function linePrefix(line) {
  const m = line.match(listMarker);
  if (!m) return '';
  if (m[3]) return m[1] + (Number(m[3]) + 1) + m[2].slice(m[3].length);
  return m[1] + m[2].replace(/\[[xX]\]/, '[ ]');
}
export const lineMarker = (line) => line.match(listMarker)?.[0] ?? '';

// A one-line preview for list rows: the first line with content, without Markdown syntax.
export function excerpt(text, max = 140) {
  let inCode = false;
  let found = '';
  for (const line of String(text).split('\n')) {
    if (fence.test(line)) inCode = !inCode;
    if (
      inCode ||
      fence.test(line) ||
      /^\s*\|/.test(line) ||
      /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)
    )
      continue;
    found = line
      .replace(/^#{1,6} /, '')
      .replace(listMarker, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_~`]/g, '')
      .trim();
    if (found) break;
  }
  return found.length > max ? found.slice(0, max) + '…' : found;
}
