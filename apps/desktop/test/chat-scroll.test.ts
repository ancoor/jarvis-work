import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AWAY_PX, STICK_PX, anchorOf, distanceFromBottom, isAway, isStuck, topAfterPrepend } from '../src/chat/scroll.ts';

describe('scroll anchor', () => {
  it('keeps the same row under the eyes when rows are added above', () => {
    // viewport shows content at scrollTop 40 of 1000 high; 1500 px of older rows land above
    const anchor = anchorOf(1000, 40);
    assert.equal(topAfterPrepend(anchor, 2500), 1540);
  });
  it('is the identity when nothing was added', () => assert.equal(topAfterPrepend(anchorOf(1000, 40), 1000), 40));
  it('holds at the very top (scrollTop 0)', () => assert.equal(topAfterPrepend(anchorOf(800, 0), 1300), 500));
});

describe('stick and away thresholds', () => {
  it('measures the distance to the bottom', () => assert.equal(distanceFromBottom(1000, 300, 600), 100));
  it('follows only within 80 px of the bottom', () => {
    assert.equal(isStuck(STICK_PX), true);
    assert.equal(isStuck(STICK_PX + 1), false);
  });
  it('shows the jump pill only beyond 240 px', () => {
    assert.equal(isAway(AWAY_PX), false);
    assert.equal(isAway(AWAY_PX + 1), true);
  });
});
