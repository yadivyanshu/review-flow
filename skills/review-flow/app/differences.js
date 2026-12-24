/* Which lines were added and removed between two texts. Used by the server and by the page. */
const differences = (before, after) => {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const rows = a.length - start - end;
  const columns = b.length - start - end;
  const table = Array.from({ length: rows + 1 }, () => new Uint16Array(columns + 1));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) table[i][j] = a[start + i] === b[start + j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  }
  const lines = a.slice(0, start).map(text => [' ', text]);
  let i = 0;
  let j = 0;
  while (i < rows || j < columns) {
    if (i < rows && j < columns && a[start + i] === b[start + j]) { lines.push([' ', a[start + i]]); i += 1; j += 1; }
    else if (i < rows && (j >= columns || table[i + 1][j] >= table[i][j + 1])) { lines.push(['-', a[start + i]]); i += 1; }
    else { lines.push(['+', b[start + j]]); j += 1; }
  }
  return [...lines, ...a.slice(a.length - end).map(text => [' ', text])];
};

const NEAR = 3;
const isNearChange = rows => {
  const marks = rows.map(({ sign }) => sign !== ' ');
  return n => marks.slice(Math.max(0, n - NEAR), n + NEAR + 1).some(Boolean);
};
/** Tells which lines of a piece are open at first. Only lines that really did not change may be folded; an unchanged function that is shown for its changed constants opens at the lines that use them. */
const openLines = ({ status, rows }, constants = []) => {
  if (status === 'changed') return isNearChange(rows);
  if (status === 'same' && constants.length) return isNearChange(rows.map(row => (constants.some(name => row.text.includes(name)) ? { sign: '+' } : row)));
  return () => true;
};
if (typeof module !== 'undefined') module.exports = { differences, openLines };
