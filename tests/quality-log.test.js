const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fixture, sid } = require('./server-fixture');

test('Журнал оставляет только разрешённые поля, пропуски не превращает в нули и удаляет старые записи', async t => {
  const app = fixture(t);
  const event = { event: 'sample', session:'1234567890abcdef', peer:'abcde12345678901',
    channel:'main', loss:0, jitter:null, route:'turn', name:'forbidden', url:'forbidden', raw:'forbidden' };
  const submit = quality => app.request('/api/hm',{quality});
  await submit(event);
  await submit({...event,peer:'invalid'});
  await submit({...event,event:'unknown'});
  vm.runInContext('saveQuality()',app.context);
  const file = path.join(app.data,'_quality.json');
  const log = JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(log.length,1);
  assert.equal(log[0].loss,0);
  assert.equal(log[0].jitter,null);
  assert.equal(log[0].concealed,null);
  assert.ok(!JSON.stringify(log).includes('forbidden'));
  assert.equal((await app.request('/api/admin/quality')).status,401);
  log[0].at -= 7*86400000+1;
  fs.writeFileSync(file,JSON.stringify(log));
  fixture(t,{data:app.data});
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),[]);
});

test('Диагностику можно отключить на сервере', async t => {
  const app = fixture(t,{env:{BOARD_QUALITY:'0'}});
  await app.request('/api/hm',{quality:{event:'open',ready:500}});
  assert.equal(vm.runInContext('qualityRows.length',app.context),0);
});

test('Один звонок, повторные отчёты, перезапуск, новый звонок и удаление по МСК', async t=>{
  const app=fixture(t),session='aa1234567890abcd',peer='bb1234567890abcd';
  const hello={t:'rtc',kind:'hello',from:'client01',qs:session};
  const summary={event:'summary',session,peer,device:'iPad',browser:'Safari',duration:30000,
    seq:1,connected:0,loss:0,first:1203,gap:2000,breaks:1,rejoins:1,requests:1,played:1,recovered:1,
    name:'forbidden',ip:'forbidden',userAgent:'forbidden',raw:'forbidden'};
  const send=more=>app.request('/api/hm',{quality:{...summary,...more}});
  const pathAPI='/api/admin/call-reports';
  const read=client=>JSON.parse(vm.runInContext('JSON.stringify(reportView())',client.context));
  assert.equal((await app.request(pathAPI)).status,401);
  await send({});assert.equal((await read(app)).total,0);
  // A hello only starts a call for a connected board client.
  app.context.testApi.room(sid).clients.add({cid:hello.from,write(){}});
  assert.equal((await app.post(hello)).status,204);
  await send({});await app.post({...hello,data:{repeat:true}});
  await send({seq:2,end:'leave',gap:4000});
  await send({gap:8000});await send({seq:3,gap:0});
  await send({peer:'cc1234567890abcd',connected:null,first:null,device:'forbidden',end:'page',timeouts:1});
  const report=await read(app);
  assert.equal(report.total,1);
  assert.equal(report.days[0].partial,1);
  assert.equal(report.days[0].streams,2);
  assert.equal(report.items[0].rows[0].gap,4000);
  assert.equal(report.items[0].rows[0].connected,0);
  assert.equal(report.items[0].rows[0].rtt,null);
  assert.ok(!JSON.stringify(report).includes('forbidden'));
  await app.post({t:'rtc',kind:'bye',from:'client01'});
  const next='dd1234567890abcd';
  await app.post({...hello,qs:next});await send({session:next,end:'leave'});
  vm.runInContext('saveQuality()',app.context);
  const reopened=fixture(t,{data:app.data});
  assert.equal((await read(reopened)).total,2);
  const advance=days=>vm.runInContext('Date.now=()=>'+(Date.now()+days*86400000)+';saveQuality()',reopened.context);
  advance(7);
  const old=await read(reopened);
  assert.equal(old.days[0].calls,2);
  assert.ok(!fs.readFileSync(path.join(app.data,'_callReports.json'),'utf8').includes(session));
  advance(30);
  assert.deepEqual((await read(reopened)).days,[]);
});

test('Промежуточный отчёт после перезапуска, пустой день и отключение сводки',async t=>{
  const app=fixture(t),session='1212121212121212',peer='abababababababab';
  const hello={t:'rtc',kind:'hello',from:'client01',qs:session};
  const summary={event:'summary',session,peer,duration:16000,seq:1,timeouts:1};
  app.context.testApi.room(sid).clients.add({cid:hello.from,write(){}});
  await app.post(hello);
  await app.request('/api/hm',{quality:summary});
  vm.runInContext('saveQuality()',app.context);
  const resumed=fixture(t,{data:app.data});
  resumed.context.testApi.room(sid).clients.add({cid:hello.from,write(){}});
  await resumed.post({...hello,data:{rejoin:1}});
  await resumed.request('/api/hm',{quality:{...summary,seq:2,end:'leave'}});
  const now=vm.runInContext('reportView()',resumed.context);
  assert.equal(now.total,1);assert.equal(now.days[0].failed,1);
  const yesterday=vm.runInContext('reportView(dayKey(Date.now()-86400000))',resumed.context);
  assert.notEqual(yesterday.selected,now.selected);assert.equal(yesterday.total,0);
  const disabled=fixture(t,{env:{BOARD_QUALITY:'0'}});
  await disabled.post(hello);await disabled.request('/api/hm',{quality:summary});
  assert.equal(vm.runInContext('reportView().total',disabled.context),0);
});

test('Метрики слушателя переживают пересоздание соединения и учитывают только сыгравший резерв',()=>{
  let now=0;
  const source=fs.readFileSync(require.resolve('../board.html'),'utf8');
  const sent=[],call={on:true,session:'1234567890abcdef',peers:new Map(),logPeers:new Map(),st:{a:{mic:true}}};
  const ctx=vm.createContext({call,qualityId:()=>'1234567890abcdef',navigator:{userAgent:'Test'},
    document:{hidden:false,getElementById:()=>({_vol:100})},performance:{now:()=>now},qualitySend:x=>sent.push(x)});
  const api=vm.runInContext(source.slice(source.indexOf('function reportStart('),source.indexOf('function qualityEvent('))+
    '\n({reportStart,reportEvent,reportRoute,reportAll})',ctx);
  api.reportStart('a');
  const q=call.logPeers.get('a'),ev=(type,route='none')=>api.reportEvent('a',q,type,null,route);
  now=500;ev('connected');now=700;api.reportRoute('a','main',true);
  now=2000;ev('disconnected');ev('failed');ev('lost');
  api.reportRoute('a','none',true);
  now=4000;api.reportRoute('a','none',true);
  api.reportStart('a');assert.equal(q,call.logPeers.get('a'));
  now=4500;api.reportRoute('a','backup');now=6000;ev('connected','backup');ev('resumed','main');
  now=7000;ev('audio','main');ev('ended','main');api.reportAll('leave');api.reportAll('page');
  assert.equal(sent.length,2);
  const final=sent.at(-1);
  assert.equal(final.breaks,1);assert.equal(final.rejoins,1);
  assert.equal(final.connected,500);assert.equal(final.first,700);assert.equal(final.gap,2000);
  assert.equal(final.requests,2);assert.equal(final.played,1);assert.equal(final.recovered,1);
  assert.equal(final.wait,2500);assert.equal(final.end,'leave');
});
