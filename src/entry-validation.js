import { apiError } from './messages.js';

function invalid(key) {
  throw apiError(400, key);
}

export function entryKind(value = 'task') {
  if (!['task', 'memo', 'table'].includes(value)) invalid('invalidKind');
  return value;
}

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
