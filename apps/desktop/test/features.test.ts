import assert from 'node:assert/strict';
import { test } from 'node:test';
import { featureIcons, featureNav, featureRedirects, featureScreen, loadFeatures, todayPills, type Feature } from '../src/features.ts';
import type { Brief } from '../src/api.ts';

const demo: Feature = {
  id: 'demo',
  nav: [{ id: 'demo', label: 'Demo', icon: 'chat', group: 'tools', hideInWork: true }],
  redirects: { old: { screen: 'demo', tab: 'one' } },
  icons: { demo: 'M0 0' },
  todayPills: (b) => (b['demo'] === 3 ? [{ key: 'demo', label: 'Demo', value: '3 due', screen: 'demo' }] : []),
};
const brief = (extra: Record<string, unknown> = {}): Brief => ({ generatedAt: '', tasks: { status: 'ok', data: { overdue: [], soon: [] } }, approvals: { status: 'ok', data: 0 }, ...extra });

test('an empty feature list contributes nothing', () => {
  assert.deepEqual(featureNav([]), []);
  assert.deepEqual(featureRedirects([]), {});
  assert.deepEqual(featureIcons([]), {});
  assert.equal(featureScreen('demo', []), undefined);
  assert.deepEqual(todayPills(brief({ demo: 3 }), []), []);
});

test('a feature adds its rows, old ids, icons and Today pills', () => {
  assert.deepEqual(featureNav([demo]).map((n) => n.id), ['demo']);
  assert.deepEqual(featureRedirects([demo]), { old: { screen: 'demo', tab: 'one' } });
  assert.deepEqual(featureIcons([demo]), { demo: 'M0 0' });
  assert.deepEqual(todayPills(brief({ demo: 3 }), [demo]).map((p) => p.value), ['3 due']);
  assert.deepEqual(todayPills(brief(), [demo]), []);
  assert.deepEqual(todayPills(null, [demo]), []);
});

test('load steps all run', async () => {
  let ran = 0;
  await loadFeatures([{ id: 'a', load: async () => { ran++; } }, { id: 'b' }, { id: 'c', load: async () => { ran++; } }]);
  assert.equal(ran, 2);
});
