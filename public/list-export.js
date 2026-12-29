import { t } from './i18n.js';

// Simple one-way exports of a single list for other apps. The full backup that can be imported
// again is csv.js.
export const kindLabels = {
  task: 'kindTask',
  memo: 'kindMemo',
  table: 'kindTable',
  doc: 'kindDoc',
};
export const exportFormats = {
  txt: { type: 'text/plain' },
  csv: { type: 'text/csv' },
  tsv: { type: 'text/tab-separated-values' },
};
const kindOf = (item) => item.kind || 'task';
const oneLine = (text) => String(text).replace(/\s+/g, ' ').trim();

// Text: one item per line, so a document is only its title.
function toText(items, withKind) {
  const body = {
    task: (item) => item.title,
    memo: (item) => item.note,
    table: (item) => item.cells.join(' / '),
    doc: (item) => item.title,
  };
  return items
    .map((item) => {
      const line = oneLine(body[kindOf(item)](item));
      return withKind ? `[${t(kindLabels[kindOf(item)])}] ${line}` : line;
    })
    .join('\n');
}

// Table cells get columns of their own. Columns that would be empty are left out, so a list of
// plain tasks is just one column.
function toRows(items, withKind) {
  const width = Math.max(0, ...items.map((item) => item.cells?.length ?? 0));
  const columns = [
    [t('exportContent'), (item) => (kindOf(item) === 'memo' ? item.note : item.title)],
    ...Array.from({ length: width }, (_, i) => [
      t('exportColumn', { n: i + 1 }),
      (item) => item.cells?.[i],
    ]),
    [t('note'), (item) => (kindOf(item) === 'memo' ? '' : item.note)],
    [t('dueDate'), (item) => item.dueDate],
    [t('steps'), (item) => (item.steps ?? []).map((step) => step.title).join(' / ')],
    [t('completed'), (item) => (item.completed ? '✓' : '')],
  ].filter(([, value]) => items.some(value));
  if (withKind) columns.unshift([t('exportKind'), (item) => t(kindLabels[kindOf(item)])]);
  return [
    columns.map(([name]) => name),
    ...items.map((item) => columns.map(([, value]) => value(item) || '')),
  ];
}

// Spreadsheets run cells that look like formulas. Bullets and negative numbers stay as they are.
const inert = (text) =>
  /^[=+@\t\r]/.test(text) || (/^-\S/.test(text) && !/^-\d+([.,]\d+)*$/.test(text))
    ? "'" + text
    : text;

export function exportList(items, { format, kinds, withKind = false }) {
  const chosen = items.filter((item) => kinds.includes(kindOf(item)));
  if (!chosen.length) return '';
  if (format === 'txt') return toText(chosen, withKind);
  const rows = toRows(chosen, withKind);
  // TSV is mostly pasted, where quoting is not reliably understood: keep each cell on one line.
  if (format === 'tsv')
    return rows.map((row) => row.map((cell) => inert(oneLine(cell))).join('\t')).join('\n');
  const quote = (cell) => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);
  return rows.map((row) => row.map((cell) => quote(inert(cell))).join(',')).join('\r\n');
}

export const exportFileName = (name, format) =>
  `${name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/^\.+|[. ]+$/g, '') || 'list'}.${format}`;
