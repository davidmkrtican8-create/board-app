const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { fixture, sid, png } = require('./server-fixture');

const other = 'efgh5678';
const source = '0123456789';

function setup(t) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'uchidoska-trainer-'));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const library = path.join(data, 'trainer', source);
  fs.mkdirSync(library, { recursive: true });
  const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
  put(path.join(data, '_index.json'), {
    students: [sid, other].map(id => ({ id, owner: 'owner', name: 'Test', trn: { on: true, exam: 'ege' } }))
  });
  put(path.join(data, 'trainer', '_src.json'), { list: [{ id: source, exam: 'ege', done: true }] });
  put(path.join(library, 'tasks.json'), [
    { k: 't0', n: 10, number: '10.7', g: 'motion', a: '321', f: 't0.png' },
    { k: 't1', n: 9, g: 'work', a: '123', f: 't1.png' }
  ]);
  for (const file of ['t0.png','t1.png']) fs.writeFileSync(path.join(library, file), Buffer.from(png.split(',')[1], 'base64'));
  const app = fixture(t, { data, console: { log() {}, error() {} } });
  const trainer = async (id, body) => JSON.parse((await app.request('/api/' + id + '/trn', body)).body);
  const transfer = (token, values = {}, id = sid) => trainer(id, { t: 'board', token, w: 960, h: 480, ...values });
  return { app, library, trainer, transfer };
}

test('trainer adds only the condition to a dedicated board and reuses it on retry', async t => {
  const { app, trainer, transfer } = setup(t);
  const { task } = await trainer(sid, { t: 'next', n: 10 });
  assert.equal(task.n, 10);
  assert.equal(task.number, '10.7');
  assert.equal(task.a, undefined);
  assert.equal((await trainer(sid)).board, undefined);
  assert.ok((await transfer(task.boardToken, {}, other)).error);
  assert.ok((await transfer(task.boardToken, { w: 0 })).error);
  assert.equal(app.state().pages.length, 1);

  const first = await transfer(task.boardToken);
  assert.equal(first.page, 'trainer');
  assert.match(first.image, /^tr[0-9a-f]{20}$/);
  assert.equal(app.state().pages.find(p => p.id === first.page).title, 'Тренажёр');
  const firstImage = app.state().images.trainer[first.image];
  assert.match(firstImage.src, /^\/img\/[0-9a-f]{32}\.png$/);
  assert.equal(firstImage.w / firstImage.h, 2);
  assert.equal(app.state().images.p1, undefined);
  assert.equal(app.state().strokes.trainer[first.image + 'label'].s, '№ 10.7');
  assert.deepEqual(await transfer(task.boardToken), first);

  assert.equal((await trainer(sid, { t: 'ans', n: 10, a: '321' })).ok, true);
  assert.deepEqual(await transfer(task.boardToken), first);
  const next = await trainer(sid, { t: 'next', n: 9 });
  const second = await transfer(next.task.boardToken);
  assert.equal(second.page, first.page);
  assert.notEqual(second.image, first.image);
  assert.equal(app.state().strokes.trainer[second.image + 'label'].s, '№ 9');
  assert.ok(app.state().images.trainer[second.image].y > firstImage.y + firstImage.h);
  assert.equal(Object.keys(app.state().images.trainer).length, 2);
  assert.equal(app.context.testApi.room(other).s.pages.length, 1);
});

test('missing condition fails before creating a board', async t => {
  const { app, library, trainer, transfer } = setup(t);
  const { task } = await trainer(sid, { t: 'next', n: 10 });
  fs.unlinkSync(path.join(library, 't0.png'));
  assert.ok((await transfer(task.boardToken)).error);
  assert.equal(app.state().pages.length, 1);
});

test('all table templates use three rows and a narrow first column, and can be saved as shapes', async t => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'board.html'), 'utf8');
  const source = html.slice(html.indexOf('const TABLE_ROWS='), html.indexOf('// обычный ластик:'));
  const positions = [];
  const noop = () => {};
  const ctx = { save: noop, restore: noop, beginPath: noop, setLineDash: noop, lineTo: noop, moveTo: noop,
    stroke: noop, fillText: (...args) => positions.push(args) };
  const symbols = { table: [], motiontable: ['S', 'v', 't'], worktable: ['A', 'P', 't'] };
  const app = fixture(t);
  for (const variant of ['table', 'motiontable', 'worktable']) {
    const stroke = { id: variant, k: 'shape', s: variant, pts: [0, 0, 100, 90], c: '#123456', w: 3 };
    const lines = JSON.parse(vm.runInNewContext(source + '\nJSON.stringify(shapeGeo(' + JSON.stringify(stroke) + ').map(line=>line.p))'));
    assert.deepEqual(lines, [
      [0, 0, 100, 0, 100, 90, 0, 90, 0, 0],
      [20, 0, 20, 90], [60, 0, 60, 90], [0, 30, 100, 30], [0, 60, 100, 60]
    ]);
    positions.length = 0;
    vm.runInNewContext(source + '\ndrawShape(' + JSON.stringify(stroke) + ', "#123456")', { ctx, FONT: 'sans-serif' });
    assert.deepEqual(positions, symbols[variant].map((symbol, row) => [symbol, 10, 15 + row * 30]));
    assert.equal((await app.post({ t: 'stroke', page: 'p1', stroke })).status, 204);
    assert.equal(app.state().strokes.p1[variant].s, variant);
  }
});

test('teacher libraries are separate and shared answers update one student attempt exactly once', async t => {
  const { app, trainer } = setup(t);
  const tutor = { 'x-token': vm.runInContext(`
    T.teachers.push({id:'tutor1',login:'tutor1',name:'Test'});
    index.students.find(s=>s.id==='efgh5678').owner='tutor1';
    makeToken(byId('tutor1'));
  `, app.context) };
  const teacher = async (data, id = other) => app.request('/api/admin/trn?sid=' + id, data, tutor);
  const send = async data => JSON.parse((await teacher({sid:other,...data})).body);
  assert.equal((await teacher(undefined,sid)).status,404);
  assert.equal((await send({t:'catalog',source,n:10})).items,undefined);
  assert.equal((await teacher({t:'src-del',id:source})).status,400);
  assert.equal((await trainer(other)).nums.length,0);
  assert.equal((await trainer(sid)).nums.length,2);
  const {id} = await send({t:'src-new',name:'New',exam:'ege'});
  await send({t:'src-add',id,tasks:[{n:6,a:'123',img:png,number:'6.11'}]});
  await send({t:'src-done',id});
  const {items} = await send({t:'catalog',source:id,n:6});
  assert.equal(items[0].number,'6.11');
  assert.equal(items[0].a,undefined);
  const select = {t:'together',task:items[0].id,w:960,h:480};
  const {task} = await send(select);
  assert.equal((await send(select)).task.lesson,task.lesson);
  assert.equal((await trainer(other)).lesson.lesson,task.lesson);
  assert.equal((await trainer(other)).nums[0].all,0);
  const submit = {t:'lesson-answer',lesson:task.lesson,tries:0,a:'456'};
  assert.ok((await send(submit)).again);
  assert.ok((await send(submit)).error);
  assert.ok((await trainer(other,{t:'ans',lesson:task.lesson,tries:1,a:'123'})).ok);
  assert.equal((await trainer(other)).nums[0].all,1);
  assert.equal((await trainer(other)).lesson,undefined);
  assert.equal((await trainer(sid)).nums.length,2);
  const retry=await send(select);
  assert.ok((await send({...submit,lesson:retry.task.lesson,a:'123'})).ok);
  const result=(await trainer(other)).nums[0];
  assert.deepEqual([result.all,result.ok,result.streak],[2,1,1]);
});

test('random lesson preview respects the number and does not change board or statistics', async t => {
  const {app,trainer}=setup(t);
  const post=async data=>JSON.parse((await app.request('/api/admin/trn',data,{'x-admin':'test-only-password'})).body);
  const {id}=await post({t:'src-new',name:'Practice',exam:'ege'});
  await post({t:'src-add',id,tasks:[{img:png,n:10,number:'10.9',a:'123'}]});
  await post({t:'src-done',id});
  const before=await trainer(sid);
  const first=await post({t:'random',sid,n:10});
  const second=await post({t:'random',sid,n:10,previous:first.id});
  assert.deepEqual([first.number,second.number].sort(),['10.7','10.9']);
  assert.equal(first.a,undefined);
  assert.ok((await post({t:'random',sid,n:3})).error);
  assert.deepEqual(await trainer(sid),before);
  const result=await post({t:'together',sid,task:second.id,w:800,h:600});
  assert.equal(result.task.img,second.img);
  assert.equal(app.state().strokes.trainer[result.image+'label'].s,'№ '+second.number);
});

test('teacher can grade a preview without a board, without disclosing the key or counting twice', async t=>{
  const {app,trainer}=setup(t);
  const admin=async data=>JSON.parse((await app.request('/api/admin/trn?sid='+sid,data&&{sid,...data},{'x-admin':'test-only-password'})).body);
  const x=await admin({t:'random',n:10});
  assert.equal(x.correctAnswer,'321');
  const op={t:'preview-answer',task:x.id,revision:x.revision,a:'9'};
  assert.ok((await admin({...op,a:' '})).error);
  assert.ok((await admin(op)).again);
  assert.ok((await admin(op)).error);
  const summary=await trainer(sid);
  assert.equal(summary.lesson.tries,1);
  assert.equal(summary.lesson.correctAnswer,undefined);
  assert.equal(summary.board,undefined);
  assert.equal((await admin()).st.lesson.correctAnswer,'321');
  const retry=await trainer(sid,{t:'ans',lesson:summary.lesson.lesson,tries:1,a:'321'});
  assert.equal(retry.ok,true);
  assert.equal(retry.sum.nums.find(x=>x.n===10).all,1);
  const next=await admin({t:'random',n:9});
  const correct=await admin({t:'preview-answer',task:next.id,revision:next.revision,a:'123'});
  assert.equal(correct.ok,true);
  assert.equal((await trainer(sid)).nums.find(x=>x.n===9).streak,1);
  assert.equal(app.state().pages.some(p=>p.id==='trainer'),false);
});
