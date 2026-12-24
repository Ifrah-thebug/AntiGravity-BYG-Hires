/**
 * Live clause numbering for the contract editor. The server recalculates the same
 * labels on save — keep in step with renumber() in backend/src/services/workforce/clientContract.js.
 */
function roman(n) {
  const map = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let out = '';
  let left = n;
  for (const [v, s] of map) {
    while (left >= v) {
      out += s;
      left -= v;
    }
  }
  return out;
}

function formatNumber(n, fmt) {
  if (fmt === 'lowerRoman') return roman(n);
  if (fmt === 'upperRoman') return roman(n).toUpperCase();
  if (fmt === 'lowerLetter' || fmt === 'upperLetter') {
    const s = String.fromCharCode(97 + ((n - 1) % 26)).repeat(Math.floor((n - 1) / 26) + 1);
    return fmt === 'upperLetter' ? s.toUpperCase() : s;
  }
  if (fmt === 'decimalZero') return String(n).padStart(2, '0');
  return String(n);
}

export function renumberClauses(root) {
  const lists = new Map();
  root.querySelectorAll('[data-label]:not([data-list])').forEach((el) => el.removeAttribute('data-label'));
  root.querySelectorAll('[data-list]').forEach((el) => {
    const d = el.dataset;
    const level = Math.min(Math.max(parseInt(d.level, 10) || 0, 0), 8);
    const fmts = String(d.fmts || 'decimal').split(',');
    const starts = String(d.starts || '1').split(',').map((s) => parseInt(s, 10) || 1);
    const counters = lists.get(d.list) || [];
    lists.set(d.list, counters);
    for (let i = 0; i < level; i += 1) if (counters[i] == null) counters[i] = starts[i] ?? 1;
    counters[level] = counters[level] == null ? starts[level] ?? 1 : counters[level] + 1;
    counters.length = level + 1;
    const label = String(d.lvltext || '').slice(0, 40).replace(/%(\d)/g, (_m, i) => formatNumber(counters[i - 1] ?? 1, fmts[i - 1]));
    if (label) {
      if (d.label !== label) el.setAttribute('data-label', label);
    } else el.removeAttribute('data-label');
  });
}
