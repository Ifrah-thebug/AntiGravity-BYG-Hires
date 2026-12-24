/**
 * Minimal in-memory stand-in for the supabase-js query builder (only what the tested code uses).
 * `missingColumns`: columns that behave as if the migration has not run (PostgREST error).
 */
function createFakeSupabase({ tables = {}, missingColumns = [] } = {}) {
  const data = {};
  for (const [name, rows] of Object.entries(tables)) data[name] = rows.map((r) => ({ ...r }));
  let seq = 0;

  function missingColumnError(columns) {
    const col = columns.find((c) => missingColumns.includes(c));
    return col
      ? { message: `Could not find the '${col}' column of 'intro_bookings' in the schema cache`, code: 'PGRST204' }
      : null;
  }

  function from(table) {
    if (!data[table]) data[table] = [];
    const filters = [];
    let op = 'select';
    let selectCols = '*';
    let payload = null;
    let order = null;
    let limit = null;
    let mode = 'many';

    const cmp = (a, b) => {
      const ta = Date.parse(a);
      const tb = Date.parse(b);
      if (typeof a === 'string' && typeof b === 'string' && Number.isFinite(ta) && Number.isFinite(tb)) return ta - tb;
      return a < b ? -1 : a > b ? 1 : 0;
    };

    const builder = {
      select(cols = '*') {
        selectCols = cols;
        return builder;
      },
      insert(row) {
        op = 'insert';
        payload = row;
        return builder;
      },
      update(row) {
        op = 'update';
        payload = row;
        return builder;
      },
      upsert(row, { onConflict = 'id' } = {}) {
        op = 'upsert';
        payload = { row, keys: onConflict.split(',') };
        return builder;
      },
      delete() {
        op = 'delete';
        return builder;
      },
      is(col, val) {
        filters.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      ilike(col, val) {
        filters.push((r) => String(r[col] ?? '').toLowerCase() === String(val).replace(/\\/g, '').toLowerCase());
        return builder;
      },
      eq(col, val) {
        filters.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      neq(col, val) {
        filters.push((r) => r[col] !== val);
        return builder;
      },
      in(col, vals) {
        filters.push((r) => vals.includes(r[col]));
        return builder;
      },
      gt(col, val) {
        filters.push((r) => r[col] != null && cmp(r[col], val) > 0);
        return builder;
      },
      gte(col, val) {
        filters.push((r) => r[col] != null && cmp(r[col], val) >= 0);
        return builder;
      },
      lt(col, val) {
        filters.push((r) => r[col] != null && cmp(r[col], val) < 0);
        return builder;
      },
      lte(col, val) {
        filters.push((r) => r[col] != null && cmp(r[col], val) <= 0);
        return builder;
      },
      not(col, operator, val) {
        if (operator === 'in') {
          const vals = val.slice(1, -1).split(',').map((v) => v.replace(/"/g, ''));
          filters.push((r) => !vals.includes(r[col]));
          return builder;
        }
        filters.push((r) => !(operator === 'is' && val === null ? r[col] == null : r[col] === val));
        return builder;
      },
      or(expr) {
        const parts = expr.split(',').map((p) => {
          const [col, , ...rest] = p.split('.');
          return { col, val: rest.join('.') };
        });
        filters.push((r) => parts.some(({ col, val }) => r[col] === val));
        return builder;
      },
      order(col, { ascending = true } = {}) {
        order = { col, ascending };
        return builder;
      },
      limit(n) {
        limit = n;
        return builder;
      },
      maybeSingle() {
        mode = 'maybe';
        return builder;
      },
      single() {
        mode = 'single';
        return builder;
      },
      then(resolve, reject) {
        return Promise.resolve().then(run).then(resolve, reject);
      },
    };

    function run() {
      const referenced =
        op === 'select'
          ? selectCols === '*' ? [] : selectCols.split(',').map((s) => s.trim())
          : Object.keys(payload || {});
      const colErr = table === 'intro_bookings' ? missingColumnError(referenced) : null;
      if (colErr) return { data: null, error: colErr };

      const matches = data[table].filter((r) => filters.every((f) => f(r)));
      let rows;
      if (op === 'insert') {
        rows = (Array.isArray(payload) ? payload : [payload]).map((p) => ({ id: `id-${++seq}`, created_at: new Date().toISOString(), ...p }));
        data[table].push(...rows);
      } else if (op === 'upsert') {
        const { row, keys } = payload;
        const found = data[table].find((r) => keys.every((k) => r[k] === row[k]));
        if (found) Object.assign(found, row);
        else data[table].push({ id: `id-${++seq}`, created_at: new Date().toISOString(), ...row });
        rows = [found || data[table][data[table].length - 1]];
      } else if (op === 'delete') {
        data[table] = data[table].filter((r) => !matches.includes(r));
        rows = matches;
      } else if (op === 'update') {
        matches.forEach((r) => Object.assign(r, payload));
        rows = matches;
      } else {
        rows = [...matches];
        if (order) {
          rows.sort((a, b) => (order.ascending ? 1 : -1) * cmp(a[order.col], b[order.col]));
        }
        if (limit != null) rows = rows.slice(0, limit);
      }
      rows = rows.map((r) => ({ ...r }));
      if (mode === 'many') return { data: rows, error: null };
      if (mode === 'single' && rows.length !== 1) return { data: null, error: { message: 'not single' } };
      return { data: rows[0] || null, error: null };
    }

    return builder;
  }

  return { from, _tables: data };
}

module.exports = { createFakeSupabase };
