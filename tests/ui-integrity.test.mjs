import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

test('public/app.js has no duplicate top-level functions, no missing UI handlers, and safe sidebar selector', () => {
  const code = readFileSync(join(import.meta.dirname, '..', 'public', 'app.js'), 'utf8');

  // 1. No duplicate top-level functions
  const fnNames = [...code.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm)].map((m) => m[1]);
  const seen = new Set();
  const dups = [];
  for (const name of fnNames) {
    if (seen.has(name)) dups.push(name);
    seen.add(name);
  }
  assert.deepEqual(dups, [], `Duplicate top-level functions found: ${dups.join(', ')}`);

  // 2. Every called render*/bind*/sync*/open* function is defined
  const allDefined = new Set([
    ...[...code.matchAll(/(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g)].map((m) => m[1]),
    ...[...code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/g)].map((m) => m[1]),
  ]);
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/'(?:\\.|[^'\\])*'/g, '""')
    .replace(/"(?:\\.|[^"\\])*"/g, '""');

  const missing = new Set();
  for (const m of stripped.matchAll(/(?<![.\w$])((?:render|bind|sync|open)[A-Z][A-Za-z0-9_$]*)\s*\(/g)) {
    const fn = m[1];
    if (!allDefined.has(fn)) missing.add(fn);
  }
  assert.deepEqual([...missing], [], `Missing UI functions called in public/app.js: ${[...missing].join(', ')}`);

  // 3. Sidebar fast-render must target the direct child span (not the .context-dot span)
  assert.ok(!code.includes("querySelector('.sidebar-role-head span')"), 'Broken .sidebar-role-head span selector found');
  assert.ok(code.includes("querySelector('.sidebar-role-head > span')"), 'Expected .sidebar-role-head > span selector');
});
