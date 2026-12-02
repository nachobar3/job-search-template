// csv.mjs — parser CSV mínimo (comillas, saltos dentro de comillas, filas "ragged"). Devuelve objetos por header.
export function parse(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [h, ...body] = rows.filter((r) => r.length > 1 || r[0]);
  return body.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? ''])));
}
if (process.argv[1]?.endsWith('csv.mjs')) {
  const assert = (await import('node:assert')).default;
  const r = parse('a,b,c\n1,"x, ""y""\nz",3\n4,5\n');
  assert.deepEqual(r, [{ a: '1', b: 'x, "y"\nz', c: '3' }, { a: '4', b: '5', c: '' }]);
  console.log('csv ok');
}
