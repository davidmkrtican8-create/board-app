const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { fixture, sid } = require('./server-fixture');

test('an oversized board edit is explicitly rejected', async t => {
  const app = fixture(t);
  const response = await app.post({ t: 'title', id: 'p1', title: 'a'.repeat(1_200_001) });
  assert.equal(response.status, 413);
  assert.equal(app.state().pages[0].title, 'Test');
});

test('a replayed erase preserves a stroke restored after the original request', async t => {
  const app = fixture(t);
  const url = '/api/' + sid + '/op';
  const headers = { 'x-board-change': '1'.repeat(32) };
  const stroke = { t: 'stroke', page: 'p1', stroke: { id: 's1', k: 'pen', pts: [0, 0, 10, 10], c: '#123456', w: 4 } };
  const erase = { t: 'erase', page: 'p1', id: 's1' };

  assert.equal((await app.request(url, stroke)).status, 204);
  assert.equal((await app.request(url, erase, headers)).status, 204);
  assert.equal((await app.request(url, stroke)).status, 204);
  vm.runInContext('flushAll()', app.context);

  const restarted = fixture(t, { data: app.data });
  const replay = await restarted.request(url, erase, headers);
  assert.equal(replay.status, 204);
  assert.equal(replay.headers['X-Board-Change-Replayed'], '1');
  assert.ok(restarted.state().strokes.p1.s1);
  assert.equal(restarted.state()._acceptedChanges, undefined);
});
