const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, png } = require('./server-fixture');

test('infinite pages are opt-in and do not change subsequent standard pages', async t => {
  const app = fixture(t);
  for (const p of [{ id: 'wide', infinite: true }, { id: 'regular' }, { id: 'a4', c: 0 }]) {
    assert.equal((await app.post({ t: 'addPage', ...p })).status, 204);
  }
  const [, wide, regular, a4] = app.state().pages;
  assert.equal(wide.infinite, true);
  assert.equal(wide.c, 1);
  assert.equal(regular.infinite, undefined);
  assert.equal(regular.c, 1);
  assert.equal(a4.c, undefined);
  assert.equal(a4.infinite, undefined);
});

test('ink and images survive outside the original page', async t => {
  const app = fixture(t);
  const page = 'wide', pts = [-5321, -3200, 4200, 8100];
  await app.post({ t: 'addPage', id: page, infinite: true });
  assert.equal((await app.post({ t: 'stroke', page, stroke: { id: 'line', k: 'pen', pts, c: '#123456', w: 4 } })).status, 204);
  assert.equal((await app.post({ t: 'image', page, img: { id: 'pic', src: png, x: -2100000, y: -700, w: 100, h: 60 } })).status, 204);
  assert.deepEqual([...app.state().strokes[page].line.pts], pts);
  assert.equal(app.state().images[page].pic.x, -2100000);
  assert.equal(app.state().images[page].pic.y, -700);
  await app.post({ t: 'imgset', page, id: 'pic', x: 3200000, y: -3300000 });
  assert.equal(app.state().images[page].pic.x, 3200000);
  assert.equal(app.state().images[page].pic.y, -3300000);
});
