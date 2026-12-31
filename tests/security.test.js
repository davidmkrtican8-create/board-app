const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { fixture, sid, png, reserved } = require('./server-fixture');

const stroke = (page = 'p1', id = 's1') => ({ t: 'stroke', page, from: 'client01', stroke: { id, k: 'pen', pts: [0, 0, 10, 10], c: '#123456', w: 4 } });

test('reserved page and object identifiers are rejected without changing shared objects', async t => {
  const app = fixture(t);
  const before = vm.runInContext('JSON.stringify(Object.getOwnPropertyDescriptors(Object.prototype))', app.context);
  for (const id of reserved) {
    assert.equal((await app.post(stroke(id))).status, 400);
    assert.equal((await app.post(stroke('p1', id))).status, 400);
    assert.equal((await app.post({ t: 'image', page: id, img: { id: 'i1', src: png } })).status, 400);
    assert.equal((await app.post({ t: 'image', page: 'p1', img: { id, src: png } })).status, 400);
    assert.equal((await app.post({ t: 'imgset', page: 'p1', id, x: 1, y: 1, w: 10, h: 10 })).status, 400);
    assert.equal((await app.post({ t: 'strokeset', page: 'p1', id, pts: [0, 0] })).status, 400);
  }
  assert.equal(vm.runInContext('JSON.stringify(Object.getOwnPropertyDescriptors(Object.prototype))', app.context), before);
  assert.equal(JSON.stringify(app.state().strokes), '{}');
  assert.equal(JSON.stringify(app.state().images), '{}');
});

test('unknown pages, missing object IDs and reserved senders are rejected before broadcast', async t => {
  const app = fixture(t);
  const messages = [];
  app.context.testApi.room(sid).clients.add({ write: value => messages.push(value) });
  assert.equal((await app.post(stroke())).status, 204);
  for (const page of [null, '', 'missing']) assert.equal((await app.post(stroke(page))).status, 400);
  messages.length = 0;
  for (const op of [
    { ...stroke(), page: undefined },
    { t: 'imgset', page: 'p1', x: 1, y: 1 },
    { t: 'strokeset', page: 'p1', pts: [0, 0] },
    { t: 'erase', page: 'p1', ids: ['s1', '__proto__'] },
    ...reserved.map(from => ({ t: 'cursor', from, page: 'p1', x: 1, y: 1 }))
  ]) assert.equal((await app.post(op)).status, 400);
  assert.equal(messages.length, 0);
  assert.ok(app.state().strokes.p1.s1);
});

test('reserved room paths return 404 instead of reading inherited cache entries', async t => {
  const app = fixture(t);
  for (const id of ['constructor', 'prototype', 'toString', 'valueOf']) {
    assert.equal((await app.request('/api/' + id + '/events')).status, 404);
    assert.equal((await app.request('/api/ice?r=' + id)).status, 404);
  }
});

test('ordinary drawing, moving, deleting and image insertion still work', async t => {
  const app = fixture(t);
  assert.equal((await app.post(stroke())).status, 204);
  assert.equal((await app.post({ t: 'strokeset', page: 'p1', id: 's1', pts: [2, 2, 12, 12] })).status, 204);
  assert.equal(JSON.stringify(app.state().strokes.p1.s1.pts), '[2,2,12,12]');
  assert.equal((await app.post({ t: 'image', page: 'p1', img: { id: 'i1', src: png, x: 0, y: 0, w: 10, h: 10 } })).status, 204);
  assert.match(app.state().images.p1.i1.src, /^\/img\//);
  assert.equal((await app.post({ t: 'imgset', page: 'p1', id: 'i1', x: 20, y: 30, w: 40, h: 50 })).status, 204);
  assert.equal(app.state().images.p1.i1.x, 20);
  assert.equal((await app.post({ t: 'erase', page: 'p1', ids: ['s1', 'i1'] })).status, 204);
  assert.equal(JSON.stringify(app.state().strokes.p1), '{}');
  assert.equal(JSON.stringify(app.state().images.p1), '{}');
});

test('page creation and call signals without a page remain compatible', async t => {
  const app = fixture(t);
  assert.equal((await app.post({ t: 'addPage', id: 'p2', title: 'New page' })).status, 204);
  assert.equal((await app.post(stroke('p2'))).status, 204);
  assert.equal((await app.post({ t: 'rtc', kind: 'hello', from: 'client01', to: null, data: { label: 'Test' } })).status, 204);
  assert.equal((await app.post({ t: 'au', from: 'client01', k: 'on', to: 'client02' })).status, 204);
  assert.equal((await app.post({ t: 'au', from: 'client01', d: 'AAAA' })).status, 204);
});

test('proxied SVG and raster images receive a sandbox without script or origin privileges', async t => {
  const app = fixture(t);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
  for (const type of ['image/svg+xml', 'image/png', 'image/jpeg', 'image/webp']) {
    const bytes = type === 'image/svg+xml' ? Buffer.from(svg) : Buffer.from(png.split(',')[1], 'base64');
    app.image(type, bytes);
    const response = await app.request('/api/img?r=' + sid + '&u=' + encodeURIComponent('https://images.example/test'));
    assert.equal(response.status, 200);
    assert.equal(response.headers['Content-Type'], type);
    assert.equal(response.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(response.headers['Cache-Control'], 'no-store');
    const csp = response.headers['Content-Security-Policy'];
    assert.match(csp, /(?:^|;)\s*sandbox\s*(?:;|$)/);
    assert.match(csp, /default-src 'none'/);
    assert.doesNotMatch(csp, /allow-scripts|allow-same-origin/);
    assert.equal(Buffer.compare(response.body, bytes), 0);
  }
});

test('board lock is enforced per verified group member, with live calls and teacher writes preserved', async t => {
  const app = fixture(t);
  const admin = { 'x-admin': 'test-only-password' };
  const group = 'team01';
  vm.runInContext("index.students.push({id:'other01',owner:'owner',name:'B'},{id:'team01',type:'group',owner:'owner',name:'G',members:['abcd1234','other01']})",app.context);
  const lock = (id, locked) => app.request('/api/admin/op',{t:'boardAccess',id,student:sid,locked},admin);
  const op = (body, headers) => app.request('/api/team01/op',body,headers);
  const enter = async id => {
    const {headers} = await app.request('/b/'+id);
    return {cookie:headers['Set-Cookie'].split(';')[0],'x-group-tag':new URL(headers.Location,'http://localhost').searchParams.get('u')};
  };
  const a=await enter(sid), b=await enter('other01');
  await lock(group,true);
  const unlock={t:'boardAccess',id:group,student:sid,locked:false};
  await app.request('/api/admin/op',unlock,a);
  await app.request('/api/admin/op',unlock,{...admin,...a});
  for(const headers of [a,{...admin,...a}]) {
    const access=await app.request('/api/'+group+'/access',undefined,headers);
    assert.equal(access.status,200);
    assert.deepEqual(JSON.parse(access.body),{locked:true});
    for(const t of ['cursor','laser','live','erase','view','calc'])
      assert.equal((await op({t,from:'client01',x:10,y:15,page:'p1',pts:[10,15]},headers)).status,403);
  }
  for (const h of [a,{}, {...a,'x-group-tag':b['x-group-tag']}]) {
    assert.equal((await op(stroke(),h)).status,403);
    assert.equal((await op({t:'addPage',id:'extra'},h)).status,403);
  }
  assert.equal((await op(stroke(),b)).status,204);
  assert.equal((await op(stroke(),admin)).status,204);
  assert.equal((await op({t:'rtc',kind:'hello',from:'client01'},a)).status,204);
  await lock(group,false);
  assert.equal((await op(stroke(),a)).status,204);
  await lock(sid,true);
  assert.equal((await app.post(stroke())).status,403);
  await lock(sid,false);
  assert.equal((await app.post(stroke())).status,204);
});

test('materials copy keeps image geometry and task text in both rooms, full copy keeps ink', async t => {
  const app=fixture(t), s=app.state();
  vm.runInContext("index.students.push({id:'other01',owner:'owner',name:'B'})",app.context);
  s.images.p1={photo:{x:33,y:240,w:700,h:100,src:png},solution_123:{src:png}};
  s.strokes.p1={pen:stroke().stroke,h12345678t:{k:'text',s:'Question'},text:{k:'text',s:'Answer'}};
  const source=()=>JSON.stringify([s.images.p1,s.strokes.p1]), before=source();
  for(const to of [sid,'other01']) for(const imagesOnly of [true,false]){
    const res=await app.request('/api/admin/op',{t:'copyBoard',from:sid,page:'p1',to,imagesOnly},{'x-admin':'test-only-password'});
    const {page}=JSON.parse(res.body), dest=app.context.testApi.room(to).s;
    assert.notEqual(page,'p1');
    assert.equal(JSON.stringify(dest.images[page].photo),JSON.stringify(s.images.p1.photo));
    assert.deepEqual(Object.keys(dest.strokes[page]),imagesOnly?['h12345678t']:Object.keys(s.strokes.p1));
    assert.equal(!!dest.images[page].solution_123,!imagesOnly);
    assert.equal(source(),before);
  }
});

test('older homework reviews keep the question and its picture without worked answers', async t => {
  const app=fixture(t), s=app.state();
  const id=n=>'r'+String(n).padStart(18,'0');
  s.strokes.p1={
    [id(1)]:{k:'text',s:'Задача 1',pts:[60,50],c:'#6542ba'},
    [id(2)]:{k:'text',s:'Question',pts:[60,100]},
    [id(4)]:{k:'text',s:'Ответ ученика: 7',pts:[60,400]}
  };
  s.images.p1={[id(3)]:{y:200,src:png},[id(5)]:{y:500,src:png}};
  const res=await app.request('/api/admin/op',{t:'copyBoard',from:sid,page:'p1',to:sid,imagesOnly:true},{'x-admin':'test-only-password'});
  const {page}=JSON.parse(res.body);
  assert.deepEqual(Object.keys(s.strokes[page]),[id(1),id(2)]);
  assert.deepEqual(Object.keys(s.images[page]),[id(3)]);
});

test('team pilot needs an explicit account match, invite acceptance and a live page grant', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const data = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'team-acl-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const put=(id,v)=>fs.writeFileSync(path.join(data,id+'.json'),JSON.stringify(v));
  put('_teachers',{teachers:[{id:'peer01',login:'peer-test',name:'Test'},{id:'other01',login:'other',name:'Test'}]});
  put('_index',{students:[{id:sid,owner:'owner',name:'Sample'}]});
  put(sid,{pages:[{id:'p1',title:'Shared'},{id:'p2',title:'Private'}],strokes:{},images:{}});
  const owner={'x-admin':'test-only-password'}, url='/api/admin/team';
  for (const config of [null,{id:'other01',login:'peer-test'},{id:'peer01',login:'other'}]) {
    if (config) put('_team-pilot',config);
    const off=fixture(t,{data});
    assert.equal((await off.request(url,undefined,owner)).status,403);
  }
  put('_team-pilot',{id:'peer01',login:'peer-test'});
  const app=fixture(t,{data});
  const headers=id=>({'x-token':vm.runInContext('makeToken(byId("'+id+'"))',app.context)});
  const peer=headers('peer01'), other=headers('other01');
  const post=async(body,h=owner)=>app.request(url,body,h);
  const state=res=>JSON.parse(res.body).spaces[0];
  const space=state(await post({t:'create',name:'Team'})).id;
  assert.ok(JSON.parse((await post({t:'invite',space,login:'other'})).body).error);
  const link=async()=>state(await post({t:'createLink',space})).link.code;
  const join=code=>post({t:'joinLink',code},peer);
  const first=await link();
  assert.equal((await post({t:'joinLink',code:first},other)).status,403);
  assert.equal((await post({t:'deleteTeam',space},peer)).status,403);
  await post({t:'cancelLink',space});
  assert.ok(JSON.parse((await join(first)).body).error);
  const code=await link();
  assert.equal(JSON.parse((await post({t:'previewLink',code},peer)).body).space,space);
  assert.equal(state(await join(code)).accepted,true);
  await post({t:'revoke',space});
  assert.ok(JSON.parse((await join(code)).body).error);
  await post({t:'invite',space,login:' PEER-test '});
  const grant=state(await post({t:'share',space,sid,page:'p1'})).grants[0];
  const edit=(h,page='p1')=>app.request('/api/team/'+grant.key+'/'+page+'/op',stroke(page),h);
  assert.equal((await edit(peer)).status,403);
  const accepted=await post({t:'accept',space},peer);
  assert.equal(accepted.body.includes(sid),false);
  assert.equal(accepted.body.includes('Private'),false);
  assert.equal((await edit(other)).status,403);
  assert.equal((await edit(peer,'p2')).status,403);
  assert.equal((await edit(peer)).status,204);
  assert.ok(app.state().strokes.p1.s1);
  assert.equal((await post({t:'remove',space,key:grant.key},peer)).status,403);
  assert.equal((await post({t:'deleteTeam',space},peer)).status,403);
  vm.runInContext("index.students.push({id:'group01',owner:'owner',type:'group',members:['abcd1234']},{id:'outside1',owner:'owner',name:'Outside'})",app.context);
  const pin=()=>post({t:'sidebar',space,sid:'group01',pin:true});
  await pin();
  const list=async()=>state(await app.request(url,undefined,peer)).grants;
  const auto=(await list()).find(g=>g.label==='Sample');
  assert.equal(auto.pages.length,2);
  assert.ok(!(await list()).some(g=>g.label==='Outside'));
  const write=(id,h=peer)=>app.request('/api/team/'+auto.key+'/'+id+'/op',stroke(id),h);
  assert.equal((await write('p2')).status,204);
  assert.equal((await write('p2',other)).status,403);
  app.state().pages.push({id:'p3',title:'Future'});
  assert.equal((await write('p3')).status,204);
  vm.runInContext("index.students.find(s=>s.id==='group01').members=[]",app.context);
  assert.equal((await write('p2')).status,403);
  vm.runInContext("index.students.find(s=>s.id==='group01').members=['abcd1234']",app.context);
  await post({t:'revoke',space});
  assert.equal((await write('p3')).status,403);
  await post({t:'deleteTeam',space});
  assert.equal(JSON.parse((await app.request(url,undefined,owner)).body).spaces.length,0);
  assert.equal((await edit(peer)).status,403);
  assert.ok(app.state().strokes.p1.s1);
});

test('team batch grants are atomic, reject stale selection and support folder exceptions',async t=>{
  const fs=require('node:fs'),path=require('node:path');
  const data=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'team-selection-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const put=(id,v)=>fs.writeFileSync(path.join(data,id+'.json'),JSON.stringify(v));
  put('_teachers',{teachers:[{id:'peer01',login:'peer-test'}]});
  put('_team-pilot',{id:'peer01',login:'peer-test'});
  put('_index',{students:[{id:sid,owner:'owner'},{id:'other01',owner:'peer01'}]});
  put(sid,{pages:[{id:'p1',f:'f1'},{id:'p2',f:'f1'},{id:'p3',f:'f2'}],
    folders:[{id:'f1',name:'A'},{id:'f2',name:'B'}],strokes:{},images:{}});
  const app=fixture(t,{data}),admin={'x-admin':'test-only-password'},url='/api/admin/team';
  const post=body=>app.request(url,body,admin);
  const state=res=>JSON.parse(res.body).spaces[0];
  const space=state(await post({t:'create',name:'Space'})).id;
  vm.runInContext("index.students.push({id:'group01',owner:'owner',type:'group',members:['abcd1234','abcd1234','other01']})",app.context);
  const pin=(sid,pin=true)=>post({t:'sidebar',space,sid,pin});
  assert.equal((await pin('other01')).status,403);
  const roster=state(await pin('group01'));
  assert.deepEqual(roster.sidebar.map(s=>s.id),['group01',sid]);
  assert.deepEqual(roster.grants.map(g=>g.source).sort(),[sid,'group01'].sort());
  assert.equal(roster.grants.find(g=>g.source===sid).pages.length,3);
  vm.runInContext("index.students.find(s=>s.id==='group01').members=[]",app.context);
  assert.deepEqual(state(await app.request(url,undefined,admin)).sidebar.map(s=>s.id),['group01']);
  assert.deepEqual(state(await pin('group01',false)).sidebar,[]);
  const revision=async()=>JSON.parse((await app.request(url+'?space='+space+'&source='+sid,undefined,admin)).body).revision;
  const change={sid,revision:await revision(),folders:['f1','f2'],pages:['p1','p3']};
  const save=(...changes)=>post({t:'selection',space,changes});
  assert.equal((await save(change,{...change,sid:'other01'})).status,403);
  assert.equal(state(await app.request(url,undefined,admin)).grants.length,0);
  const first=state(await save(change)).grants;
  assert.deepEqual(first.map(g=>g.pages.map(p=>p.id)),[['p1'],['p3']]);
  assert.ok(JSON.parse((await save(change)).body).error);
  app.state().pages.push({id:'p4',f:'f1'});
  const live=state(await app.request(url,undefined,admin)).grants;
  assert.deepEqual(live[0].pages.map(p=>p.id),['p1','p4']);
  const updated=state(await save({...change,revision:await revision(),pages:['p2','p3']})).grants;
  assert.equal(updated[0].key,first[0].key);
  assert.deepEqual(updated[0].pages.map(p=>p.id),['p2']);
});

test('gel pen pilot is advertised only to the authenticated owner on their own board', async t => {
  const app = fixture(t);
  const admin = { 'x-admin': 'test-only-password' };
  const access = async (id, headers) => JSON.parse((await app.request('/api/'+id+'/access', undefined, headers)).body);
  assert.equal((await access(sid, admin)).gelPen, true);
  assert.equal((await access(sid, {})).gelPen, undefined);
  vm.runInContext("index.students.push({id:'trial02',owner:'teacher02',name:'Demo'})", app.context);
  assert.equal((await access('trial02', admin)).gelPen, undefined);
});

test('owner storage totals split shared board media once and include saved lessons and trash',async t=>{
  const fs=require('node:fs'),path=require('node:path');
  const data=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'usage-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const put=(name,dataValue)=>{
    const file=path.join(data,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,typeof dataValue==='number'?Buffer.alloc(dataValue):JSON.stringify(dataValue));
    return fs.statSync(file).size;
  };
  put('_teachers.json',{teachers:[{id:'peer01',name:'Tutor',login:'tutor'}]});
  put('_index.json',{students:[{id:sid,owner:'owner'},{id:'other01',owner:'peer01'}],trash:[{id:'old01',owner:'peer01'}]});
  const media='img/'+'a'.repeat(32)+'.png',record='b'.repeat(32);
  put(media,100);
  const img={src:'/'+media};
  const boards=put(sid+'.json',{images:{p1:{a:img,b:img}}})+put('other01.json',{images:{p2:{c:img}}})+put('old01.json',{});
  put('hw/other01/a.png',311);
  put('hw/other01.json',[]);
  put('_ref.json',{owner:[{id:'example',ext:'pdf'}]});
  put('ref/example.pdf',99);
  put('_lessons/'+record,750);
  put('_lessons/'+record+'.json',{id:record,owner:'owner',room:sid,size:750,until:Date.now()+60000});
  const app=fixture(t,{data}),url='/api/admin/storage';
  assert.equal((await app.request(url)).status,401);
  assert.equal((await app.request(url,undefined,{'x-token':vm.runInContext('makeToken(byId("peer01"))',app.context)})).status,403);
  const get=async()=>JSON.parse((await app.request(url,undefined,{'x-admin':'test-only-password'})).body);
  const [a,b]=await Promise.all([get(),get()]);
  assert.equal(a.at,b.at);
  assert.ok(a.capacity>0&&a.free>=0);
  assert.equal(a.errors,0);
  assert.equal(a.total,boards+100+311+2+99+750);
  assert.deepEqual(a.rows.map(x=>x.photos),[50,50]);
  assert.equal(a.rows[0].recordings,750);
  assert.equal(a.rows[0].files,99);
  assert.equal(a.rows[1].homework,313);
});

test('wrapped long text keeps the original for editing and rejects inconsistent content', async t => {
  const app = fixture(t);
  const rawText = 'Выражение '.repeat(130).trim();
  const op = stroke();
  Object.assign(op.stroke, {k:'text', pts:[800,30], w:22, s:rawText.replaceAll(' ', ' \n'), rawText});
  assert.equal((await app.post(op)).status, 204);
  assert.equal(app.state().strokes.p1.s1.rawText, rawText);
  op.stroke.id = 's2';
  op.stroke.rawText += 'x';
  assert.equal((await app.post(op)).status, 400);
});
