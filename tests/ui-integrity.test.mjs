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

  // 4. All modal dialogs use native <dialog> without manual role="dialog" / aria-modal
  assert.ok(!code.includes('role="dialog"'), 'Found legacy role="dialog" in public/app.js');
  assert.ok(!code.includes('aria-modal="true"'), 'Found legacy aria-modal="true" in public/app.js');

  // 5. Modern CSS checks for overlay scroll lock, top-layer transitions, typography, and validation
  const css = readFileSync(join(import.meta.dirname, '..', 'public', 'styles.css'), 'utf8');
  assert.ok(!/body\.overlay-open\s*\{[^}]*overflow\s*:\s*hidden/.test(css), 'Do not lock scrolling with overflow: hidden on body.overlay-open');
  assert.ok(css.includes('text-wrap: balance'), 'Expected text-wrap: balance in styles.css');
  assert.ok(css.includes('text-wrap: pretty'), 'Expected text-wrap: pretty in styles.css');
  assert.ok(css.includes(':user-invalid'), 'Expected :user-invalid in styles.css');
  assert.ok(css.includes('transition-behavior: allow-discrete'), 'Expected transition-behavior: allow-discrete in styles.css');

  // 6. Motion & focus primitives: crossfade, shared element, sidebar magnification, focus blur
  assert.ok(code.includes('function transitionView('), 'Expected transitionView helper in public/app.js');
  assert.ok(code.includes('function findCardTitleElement('), 'Expected findCardTitleElement helper in public/app.js');
  assert.ok(code.includes('function bindSidebarMagnification('), 'Expected bindSidebarMagnification helper in public/app.js');
  assert.ok(code.includes('document.startViewTransition'), 'Expected native View Transitions API in public/app.js');
  assert.ok(code.includes('shared-card-title'), 'Expected shared-card-title view transition name in public/app.js');
  assert.ok(code.includes("'--mag'"), 'Expected --mag CSS custom property in public/app.js');

  assert.ok(css.includes('::view-transition-old(shell-view)'), 'Expected shell-view old crossfade rule');
  assert.ok(css.includes('::view-transition-new(shell-view)'), 'Expected shell-view new crossfade rule');
  assert.ok(css.includes('::view-transition-group(shared-card-title)'), 'Expected shared-card-title group transition');
  assert.ok(css.includes(':has(> .disclosure-card[open]) > .disclosure-card:not([open])'), 'Expected sibling blur on expanded disclosure card');
  assert.ok(css.includes('body.overlay-open .app-shell'), 'Expected background blur on overlay-open .app-shell');

  // 7. Global iOS motion system tokens, physics, reverse shared-element, and perf rules
  for (const token of ['--motion-crossfade', '--motion-shared', '--motion-blur', '--motion-modal', '--motion-nav', '--ease-ios']) {
    assert.ok(css.includes(token), `Expected motion token ${token} in styles.css`);
  }
  assert.ok(!/transition\s*:\s*all\b/.test(css), 'Avoid transition: all in styles.css');
  assert.ok(code.includes('const MOTION = Object.freeze('), 'Expected centralized MOTION config in public/app.js');
  assert.ok(code.includes('dockMaxScale: 1.18'), 'Expected dockMaxScale capped at 1.18');
  assert.ok(code.includes('function removeDialogAfterExit('), 'Expected smooth dialog exit helper');
  assert.ok(code.includes('lastNavSharedOrigin'), 'Expected reverse nav shared-element tracking');
  assert.ok(code.includes('lastOverlaySharedOrigin'), 'Expected reverse overlay shared-element tracking');

  // 8. Authenticated URL cleanup removes ?acceso=1 and temporary parameters via history.replaceState
  assert.ok(code.includes('function cleanAuthenticatedUrl('), 'Expected cleanAuthenticatedUrl helper in public/app.js');
  assert.ok(/function cleanAuthenticatedUrl\([\s\S]*?history\.replaceState/.test(code), 'Expected cleanAuthenticatedUrl to call history.replaceState');
  assert.ok(/function render\([\s\S]*?cleanAuthenticatedUrl\(\)/.test(code), 'Expected render() to call cleanAuthenticatedUrl()');
  assert.ok(/async function login\([\s\S]*?cleanAuthenticatedUrl\(\)/.test(code), 'Expected login() to call cleanAuthenticatedUrl()');
});
