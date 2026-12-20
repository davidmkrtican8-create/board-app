const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fixture } = require('./server-fixture');

test('Отрезок разделяется по границам перекрытия и по глубине, без разрыва на диагонали грани', () => {
  const src = fs.readFileSync(path.join(__dirname, '../board.html'), 'utf8');
  const geometry = src.slice(src.indexOf('function buildFaces('), src.indexOf('function drawBuild('));
  const { buildFaces, buildSpans } = new Function(geometry + '\nreturn { buildFaces, buildSpans }')();
  const P = [[0,0,0], [1,0,0], [1,1,0], [0,1,0]];
  const faces = buildFaces({ F: [[0,1,2,3]] }, P, [true]);
  const spans = (a,b) => buildSpans(a,b,faces);
  assert.deepEqual(spans([-.5,.5,-1], [1.5,.5,-1]), [[0,.25,false], [.25,.75,true], [.75,1,false]]);
  assert.deepEqual(spans([0,.5,-1], [1,.5,1]), [[0,.5,true], [.5,1,false]]);
  assert.deepEqual(spans([0,.5,1], [1,.5,-1]), [[0,.5,false], [.5,1,true]]);
  assert.deepEqual(spans([0,0,0], [1,1,0]), [[0,1,false]]);
  assert.deepEqual(spans([0,0,-1], [1,1,-1]), [[0,1,true]]);
  assert.deepEqual(spans([0,.5,1], [1,.5,1]), [[0,1,false]]);
});

test('Сервер сохраняет ручное построение и отклоняет некорректные привязки', async t => {
  const app = fixture(t);
  const save = j => app.post({ t: 'stroke', page: 'p1', stroke: {
    id: 'box', k: 'solid', c: '#123456', w: 3, pts: [100,100,500,500], s: JSON.stringify(j)
  } });
  const base = { t: 'box', y: .5, p: -.3, sec: [[0,1,.25],[2,3,.5],[6,7,.5]] };
  const points = Array.from({ length: 48 }, (_,i) => [0,1,(i+1)/50]);
  const lines = points.slice(1).map((_,i) => [i,i+1]);
  const j = { ...base, build: { points, lines } };
  assert.ok(JSON.stringify(j).length > 600);
  assert.equal((await save(j)).status, 204);
  for (const bad of [
    { points: [...points,[0,1,.1]], lines }, { points, lines: [[0,48]] },
    { points, lines: [[1,1]] }, { points, lines: Array(97).fill([0,1]) },
    { points: [[0,8,.5]], lines: [] }, { points: [[0,1,5,.8,.4]], lines: [] },
    { points: [[0,1,-1]], lines: [] }
  ]) assert.equal((await save({ ...base, build: bad })).status, 400);
  assert.equal((await save({ ...base, padding: 'x'.repeat(601) })).status, 400);
  assert.deepEqual(JSON.parse(app.state().strokes.p1.box.s), j);
});

test('Привязка пера заменяет исходный штрих только после проверки всего построения', async t => {
  const app = fixture(t);
  const save = (stroke, sectionIds) => app.post({ t: 'stroke', page: 'p1', stroke, sectionIds });
  const shape = { id:'base', k:'solid', c:'#1a1a1a', w:3, pts:[10,10,410,410], s:JSON.stringify({ t:'cube',y:0,p:0 }) };
  const line = { id:'ink', k:'pen', c:'#d32f2f', w:3, pts:[60,90,65,95], pr:[.5,.7] };
  const path = { c:line.c,w:line.w,pts:[-.75,-.6,-.725,-.575],pr:line.pr,d:1,cuts:[[.35,.55]] };
  const group = { basis:[[0,0,0],[1,0,0],[0,1,0]], paths:[path] };
  assert.equal((await save(shape)).status,204);
  assert.equal((await save(line)).status,204);
  const bind = (g,ids=['ink']) => save({ ...shape,ink3:[g] },ids);
  assert.equal((await bind(group,['base'])).status,400);
  assert.equal((await bind({ ...group,basis:[] })).status,400);
  const withDepth={...group,ray:[0,0,1],paths:[{...path,depth:[.3,.4]}]};
  assert.equal((await bind({...withDepth,ray:[0,1]})).status,400);
  assert.equal((await bind({...withDepth,paths:[{...path,depth:[.3]}]})).status,400);
  assert.equal((await bind({ ...group,paths:[{...path,pts:[1,2,3]}] })).status,400);
  assert.equal((await bind({ ...group,paths:[{...path,pr:[.2]}] })).status,400);
  for (const invalid of [{d:2},{cuts:[[-.1,.2]]},{cuts:[[.2,1.1]]},{cuts:[[.2,.7],[.6,.8]]}]) {
    assert.equal((await bind({ ...group,paths:[{...path,...invalid}] })).status,400);
    assert.equal((await save({...line,...invalid})).status,400);
  }
  assert.equal(app.state().strokes.p1.ink.k,'pen');
  assert.equal((await bind(group)).status,204);
  assert.equal(app.state().strokes.p1.ink,undefined);
  assert.deepEqual(structuredClone(app.state().strokes.p1.base.ink3),[group]);
  assert.equal((await save(line)).status,204);
  assert.equal((await bind(withDepth)).status,204);
  assert.deepEqual(structuredClone(app.state().strokes.p1.base.ink3),[withDepth]);
});
