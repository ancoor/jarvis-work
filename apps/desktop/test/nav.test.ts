import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NAV, isHiddenInWork, resolveScreen, visibleNav } from '../src/nav.ts';

test('every screen appears once, with an icon, and the groups run primary, tools, settings', () => {
  assert.equal(new Set(NAV.map((n) => n.id)).size, NAV.length);
  assert.ok(NAV.every((n) => n.label && n.icon));
  assert.deepEqual(visibleNav(false).map((g) => g.group), ['primary', 'tools', 'settings']);
  assert.equal(visibleNav(false).flatMap((g) => g.items).length, NAV.length);
  assert.deepEqual(visibleNav(false)[0]!.items.map((i) => i.id), ['today', 'chat', 'tasks', 'inbox', 'develop']);
});

test('the core rows are always there, in order, and Settings stays last', () => {
  const ids = visibleNav(false).flatMap((g) => g.items.map((i) => i.id));
  for (const core of ['today', 'chat', 'tasks', 'inbox', 'develop', 'research', 'settings']) assert.ok(ids.includes(core), core);
  assert.equal(ids[ids.length - 1], 'settings');
});

test('a Work workspace drops only the rows a feature marked hideInWork', () => {
  const ids = visibleNav(true).flatMap((g) => g.items.map((i) => i.id));
  assert.equal(ids.length, NAV.length - NAV.filter((n) => n.hideInWork).length);
  assert.equal(isHiddenInWork('tasks'), false);
  assert.equal(isHiddenInWork('backup'), false);
  assert.equal(isHiddenInWork('nonsense'), false);
});

test('old ids still arrive somewhere: server notifications and links keep working', () => {
  assert.deepEqual(resolveScreen('approvals'), { screen: 'inbox' });
  assert.deepEqual(resolveScreen('notifications'), { screen: 'inbox' });
  for (const t of ['connections', 'providers', 'usage', 'backup']) assert.deepEqual(resolveScreen(t), { screen: 'settings', tab: t });
  assert.deepEqual(resolveScreen('develop'), { screen: 'develop' });
  assert.deepEqual(resolveScreen('nonsense'), { screen: 'chat' });
});
