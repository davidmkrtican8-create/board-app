const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture, sid } = require('./server-fixture');

test('cards can conceal answers, carry text, move and resize', async t => {
  const app = fixture(t);
  const card = { id:'c1', k:'card', pts:[-200,-100,200,100], c:'#53d781', s:'', w:1 };
  const save = stroke => app.post({t:'stroke', page:'p1', stroke});
  assert.equal((await save(card)).status,204);
  const read = () => app.state().strokes.p1.c1;
  assert.equal(read().k,'card');
  assert.equal(read().s,'');
  card.s='Площадь\nS = a × b';
  assert.equal((await save(card)).status,204);
  const pts = [0,0,500,140];
  assert.equal((await app.post({t:'strokeset',page:'p1',id:'c1',pts})).status,204);
  assert.deepEqual([...read().pts],pts);
  assert.equal(read().s,card.s);
  for(const changed of [{s:'x'.repeat(601)},{pts:[1,2]},{c:'#aaaaa'}]){
    assert.equal((await save({...card,...changed})).status,400);
  }
  assert.equal(read().s,card.s);
});

test('paper is set per page by the teacher and defaults to white', async t => {
  const app = fixture(t);
  const paper = {t:'pagePaper',id:'p1',paper:'mint'};
  const change = value => app.request('/api/'+sid+'/op',{...paper,paper:value},{'x-admin':'test-only-password'});
  assert.equal((await app.post(paper)).status,403);
  assert.equal((await change('mint')).status,204);
  assert.equal((await change('unknown')).status,400);
  await app.post({t:'addPage',id:'new',infinite:true});
  assert.equal(app.state().pages[0].paper,'mint');
  assert.equal(app.state().pages[1].paper,undefined);
  assert.equal((await change('white')).status,204);
  assert.equal(app.state().pages[0].paper,undefined);
});

test('teacher changes ruling independently of paper, students see saved state', async t => {
  const app = fixture(t);
  const post = data => app.request('/api/'+sid+'/op',{t:'pagePaper',id:'p1',...data},{'x-admin':'test-only-password'});
  await post({paper:'sky'});
  for(const ruling of ['none','line','grid']){
    assert.equal((await post({ruling})).status,204);
    assert.equal(app.state().pages[0].ruling||'grid',ruling);
    assert.equal(app.state().pages[0].paper,'sky');
  }
  assert.equal((await post({ruling:'bad',paper:'mint'})).status,400);
  assert.equal(app.state().pages[0].paper,'sky');
});

test('new eraser marks preserve typed text without changing legacy marks', async t=>{
  const app = fixture(t);
  for(const id of ['legacy','new']){
    const stroke={id,k:'ers',pts:[10,20,40,50],w:30,c:'#000000'};
    if(id==='new')stroke.s='ink';
    assert.equal((await app.post({t:'stroke',page:'p1',stroke})).status,204);
    assert.equal(app.state().strokes.p1[id].s,stroke.s);
  }
});
