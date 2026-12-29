import test from 'node:test';
import assert from 'node:assert/strict';
import { exportList, exportFileName } from '../public/list-export.js';

const all = ['task', 'memo', 'table', 'doc'];
const items = [
  { kind: 'task', title: '牛乳', note: '低脂肪,2本', dueDate: '2026-12-31', completed: true },
  { kind: 'memo', title: '', note: '1行目\n2行目' },
  { kind: 'table', title: '', note: '', cells: ['りんご', '3', '-5'] },
  { kind: 'doc', title: '議事録', note: '# 本文\n"引用"' },
];

test('text puts each item on one line, with the kind only when asked', () => {
  assert.equal(
    exportList(items, { format: 'txt', kinds: all }),
    '牛乳\n1行目 2行目\nりんご / 3 / -5\n議事録',
  );
  assert.equal(
    exportList(items, { format: 'txt', kinds: ['memo', 'doc'], withKind: true }),
    '[メモ] 1行目 2行目\n[ドキュメント] 議事録',
  );
});
test('CSV quotes only where needed and drops empty columns', () => {
  assert.equal(
    exportList(items, { format: 'csv', kinds: ['task', 'doc'] }),
    '内容,メモ,期限,完了済み\r\n牛乳,"低脂肪,2本",2026-12-31,✓\r\n議事録,"# 本文\n""引用""",,',
  );
  assert.equal(
    exportList(items, { format: 'csv', kinds: ['table'] }),
    '列1,列2,列3\r\nりんご,3,-5',
  );
});
test('TSV keeps every row on one line', () => {
  assert.equal(
    exportList(items, { format: 'tsv', kinds: ['memo', 'table'], withKind: true }),
    '種類\t内容\t列1\t列2\t列3\nメモ\t1行目 2行目\t\t\t\n表\t\tりんご\t3\t-5',
  );
});
test('formula-like cells are made inert, bullets and text exports are not touched', () => {
  const risky = ['=1+1', '-1+cmd', '- 箇条書き'].map((title) => ({ title, note: '' }));
  assert.equal(
    exportList(risky, { format: 'csv', kinds: all }),
    "内容\r\n'=1+1\r\n'-1+cmd\r\n- 箇条書き",
  );
  assert.equal(exportList(risky, { format: 'txt', kinds: all }), '=1+1\n-1+cmd\n- 箇条書き');
});
test('nothing chosen exports nothing, and file names are safe', () => {
  assert.equal(exportList(items, { format: 'csv', kinds: [] }), '');
  assert.equal(exportFileName('2026/12/30', 'csv'), '2026-12-30.csv');
  assert.equal(exportFileName('...', 'txt'), 'list.txt');
});
