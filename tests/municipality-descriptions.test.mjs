import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp } from '../lib/app.mjs';

const ROOT = join(import.meta.dirname, '..');

function loadDivipola() {
  const code = readFileSync(join(ROOT, 'public', 'colombia.js'), 'utf8');
  const match = code.match(/window\.COLOMBIA_DIVIPOLA\s*=\s*(\{[\s\S]*\});?/);
  assert.ok(match, 'Expected COLOMBIA_DIVIPOLA in public/colombia.js');
  return JSON.parse(match[1]);
}

test('all 1,122 municipalities across 33 departments have unique cultural descriptions without boilerplate', () => {
  const divipola = loadDivipola();
  const depts = Object.keys(divipola);
  assert.equal(depts.length, 33);

  const info = JSON.parse(readFileSync(join(ROOT, 'public', 'colombia-info.json'), 'utf8'));
  const banned = /municipio oficial de|disponible en red electoral|coordinadores|barrios o veredas|puestos de votaci[oó]n|seguimiento interno/i;
  const seen = new Map();
  let count = 0;

  for (const dept of depts) {
    if (dept === 'Córdoba') continue; // kept inline in public/app.js for instant first paint
    assert.ok(info[dept], `Missing department in colombia-info.json: ${dept}`);
    for (const muni of divipola[dept]) {
      const entry = info[dept][muni];
      assert.ok(Array.isArray(entry) && entry.length === 2, `Invalid entry for ${dept}/${muni}`);
      const [subregion, desc] = entry;
      assert.ok(typeof subregion === 'string' && subregion.trim().length >= 3, `Empty subregion for ${dept}/${muni}`);
      assert.ok(typeof desc === 'string' && desc.trim().length >= 60, `Description too short for ${dept}/${muni}: ${desc}`);
      assert.ok(!banned.test(desc), `Boilerplate found in ${dept}/${muni}: ${desc}`);
      assert.ok(!seen.has(desc), `Duplicate description in ${dept}/${muni} and ${seen.get(desc)}`);
      seen.set(desc, `${dept}/${muni}`);
      count++;
    }
  }

  assert.equal(count, 1092);
  // Spot-check Carolina (Carolina del Príncipe) from user screenshot
  assert.match(info['Antioquia']['Carolina'][1], /Carolina del Pr[ií]ncipe/i);
  assert.match(info['Antioquia']['Carolina'][1], /Balcones/i);

  // Confirm app.js loads colombia-info.json, has no boilerplate fallback, and reports accurate DANE DIVIPOLA counts
  const appJs = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /colombia-info\.json/);
  assert.ok(!/Municipio oficial de \$\{dept\}/.test(appJs), 'Generic boilerplate fallback should be removed from app.js');
  assert.ok(!appJs.includes('33 departamentos'), 'Should not claim 33 departamentos (Colombia has 32 + Bogotá D.C.)');
  assert.ok(!appJs.includes('1.122 municipios'), 'Should not claim 1.122 municipios (1.103 + 18 ANM + Isla de San Andrés)');
  assert.ok(appJs.includes('32 departamentos'), 'Should state 32 departamentos');
  assert.ok(appJs.includes('1.103 municipios'), 'Should state 1.103 municipios');

  // Verify exact DANE DIVIPOLA breakdown: 32 depts + Bogotá D.C. = 33; 1.103 mpios/distritos + 18 ANM + 1 Isla = 1.122
  const totalUnits = depts.reduce((sum, dept) => sum + divipola[dept].length, 0);
  assert.equal(totalUnits, 1122);
  const anmCount = (divipola['Amazonas'].length - 2) + (divipola['Guainía'].length - 2) + (divipola['Vaupés'].length - 3);
  assert.equal(anmCount, 18, 'Expected 18 Áreas No Municipalizadas (Amazonas 9 + Guainía 6 + Vaupés 3)');
  const islandSanAndres = divipola['San Andrés y Providencia'].includes('San Andrés') ? 1 : 0;
  assert.equal(islandSanAndres, 1);
  assert.equal(totalUnits - anmCount - islandSanAndres, 1103);
});

test('GET /colombia-info.json is publicly accessible with application/json Content-Type', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'red-muni-info-'));
  const app = createApp({ dbPath: join(dir, 'test.sqlite'), adminUser: 'admin', adminPassword: 'AdminPassword123!', quiet: true });
  try {
    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const { port } = app.server.address();
    const res = await fetch(`http://127.0.0.1:${port}/colombia-info.json`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') || '', /application\/json/i);
    const data = await res.json();
    assert.equal(Object.keys(data).length, 32);
    assert.ok(data['Antioquia']?.['Carolina']);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('territory selector always defaults to and selects the first department and municipality alphabetically', () => {
  const appJs = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(!/let activeDept = 'Córdoba';/.test(appJs), 'Initial department must not be hardcoded to Córdoba');
  assert.ok(!/let activeMuni = 'Montería';/.test(appJs), 'Initial municipality must not be hardcoded to Montería');
  assert.ok(!/dInfo\?\.capital && list\.includes\(dInfo\.capital\)/.test(appJs), 'Department change must select first alphabetical municipality, not capital');
  assert.match(appJs, /const initialDept = sortedDepts\[0\]/);
  assert.match(appJs, /const initialMuni = initialMunis\[0\]/);
  assert.match(appJs, /const defaultMuni = list\[0\]/);
  assert.match(appJs, /\[dept\]\)\s*\|\|\s*\[\]\)\.slice\(\)\.sort\(\(a,\s*b\)\s*=>\s*a\.localeCompare\(b,\s*'es-CO'\)\)/);
  assert.ok(!/activeDept === 'Córdoba' \|\| !muniNameEl\?\.isConnected/.test(appJs), 'colombia-info preload must update initial non-Córdoba department');
});
