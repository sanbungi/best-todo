import { apiError } from './messages.js';

function invalid(key) {
  throw apiError(400, key);
}

export const entryKinds = ['task', 'memo', 'table', 'doc'];
export function entryKind(value = 'task') {
  if (!entryKinds.includes(value)) invalid('invalidKind');
  return value;
}

// Documents are tasks with a Markdown body, so both can be completed.
export const completable = (kind) => kind === 'task' || kind === 'doc';

// Markdown documents hold far more text than a task note or memo.
export const noteLimit = (kind) => (kind === 'doc' ? 200000 : 10000);

export function entryCells(value, kind) {
  if (!Array.isArray(value) || value.length > 20 || (kind === 'table' && value.length < 1))
    invalid('tableColumnCount');
  if (kind !== 'table' && value.length) invalid('cellsOnlyForTables');
  const cells = value.map((cell) => {
    if (typeof cell !== 'string' || cell.length > 500) invalid('cellTooLong');
    return cell.trim();
  });
  if (kind === 'table' && !cells.some(Boolean)) invalid('cellsEmpty');
  return cells;
}
