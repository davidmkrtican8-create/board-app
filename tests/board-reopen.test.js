const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label) {
  for (let i = 0; i < 95; i++) {
    try { if (await fn()) return; } catch (e) { if (!/context|destroyed|undefined|Cannot find/i.test(String(e))) throw e; }
    await pause(65);
  }
  throw Error('Timed out: ' + label);
}
async function getPort() {
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}
const test = require('node:test');
const {once} = require('node:events');
const chrome = process.env.CHROME_BIN || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
 '/usr/bin/chromium','/usr/bin/google-chrome'].find(require('node:fs').existsSync);

async function tab(debugPort, name, errors) {
  const target = await fetch('http://127.0.0.1:' + debugPort + '/json/new?about:blank', { method: 'PUT' }).then(r => r.json());
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
  let next = 0;
  const pending = new Map(), events = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) {
      const [ok, bad] = pending.get(m.id);
      pending.delete(m.id);
      m.error ? bad(Error(m.error.message)) : ok(m.result);
    }
    events.get(m.method)?.(m.params);
  };
  const send = (method, params = {}) => new Promise((ok, bad) => {
    const id = ++next;
    const timer=setTimeout(()=>bad(Error(name+' '+method+' timed out')),6000);
    pending.set(id, [v=>{clearTimeout(timer);ok(v)}, e=>{clearTimeout(timer);bad(e)}]);
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Page.enable');
  await send('Network.enable');
  await send('Runtime.enable');
  events.set('Runtime.exceptionThrown', ({ exceptionDetails: e }) => errors.push([name, e.exception?.description || e.text]));
  events.set('Page.javascriptDialogOpening', () => void send('Page.handleJavaScriptDialog', {accept:true}).catch(() => {}));
  return { send, evaluate, id: target.id, ws };
}

// Handwrite «Тест 123» as separate pen gestures in the visible part of the canvas.
const paths=[
 [[0,0],[22,0]],[[11,0],[11,29]],
 [[27,20],[43,19],[40,13],[32,12],[26,18],[28,27],[36,30],[43,27]],
 [[64,13],[55,12],[50,19],[53,27],[60,29],[66,26]],
 [[72,12],[91,12]],[[82,12],[82,29]],
 [[111,9],[120,0],[120,30]],[[132,6],[138,0],[146,2],[148,10],[131,30],[149,30]],
 [[156,3],[163,0],[173,5],[166,14],[160,14],[173,18],[173,26],[165,30],[156,26]]
];
const queue = t=>t.evaluate(`new Promise((resolve,reject)=>{
 const r=indexedDB.open('uchidoska-outbox');
 r.onsuccess=()=>{const db=r.result,q=db.transaction('changes').objectStore('changes').getAll();
 q.onsuccess=()=>{db.close();resolve(q.result.filter(r=>r.seq))};q.onerror=()=>reject(q.error)}
})`);
async function closeTab(t,port){
 await t.send('Page.close');
 await until(async()=>!(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).some(x=>x.id===t.id),'actual tab closure');
 t.ws.close();
}
for(const scenario of ['normal','lost response','interrupted storage','legacy queue']){
test('offline pen survives tab closure and reopening — '+scenario,
 {skip:!chrome||!global.WebSocket?'requires Chrome and Node 22+':false,timeout:60000},async t=>{
 const errors=[];
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'board-reopen-'));
 const port=await getPort(),debug=await getPort(),url='http://127.0.0.1:'+port;
 const sid='abcd1234',file=path.join(tmp,sid+'.json');
 await fs.writeFile(path.join(tmp,'_index.json'),JSON.stringify({students:[{id:sid,name:'Test',owner:'owner',consent:{who:'adult'}}]}));
 await fs.writeFile(file,JSON.stringify({pages:[{id:'p1',title:'Test'}],images:{},strokes:{}}));
 const server=spawn(process.execPath,['server.js'],{cwd:path.resolve(__dirname,'..'),env:{
  PATH:process.env.PATH,HOST:'127.0.0.1',PORT:String(port),DATA_DIR:tmp,ADMIN_KEY:'local-test'},stdio:'ignore'});
 const browser=spawn(chrome,['--headless=new','--mute-audio','--disable-audio-output','--no-first-run',
  '--disable-background-networking','--remote-debugging-port='+debug,'--user-data-dir='+path.join(tmp,'profile'),'about:blank'],{stdio:'ignore'});
 t.after(async()=>{
  for(const p of [browser,server])if(p.exitCode===null&&!p.signalCode){const stop=once(p,'exit');p.kill();await stop}
  await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});
 });
 await until(()=>fetch(url+'/health').then(r=>r.ok).catch(()=>false),'test server');
 await until(()=>fetch('http://127.0.0.1:'+debug+'/json/version').then(r=>r.ok).catch(()=>false),'Chrome');
 async function open(name,hold=false){
  const a=await tab(debug,name,errors);
  await a.send('Emulation.setDeviceMetricsOverride',{width:1024,height:768,deviceScaleFactor:2,mobile:true});
  await a.send('Page.addScriptToEvaluateOnNewDocument',{source:`
   window.receipts=[];
   if(${scenario==='legacy queue'})Object.defineProperty(navigator,'locks',{value:undefined});
   const realFetch=window.fetch;
   window.fetch=async (u,o)=>{
    // Offline emulation may still let a loopback request reach Node before
    // failing the response. Explicitly isolate the test server as well.
    if(window.isolated||!navigator.onLine)throw new TypeError('Offline');
    const response=await realFetch(u,o);
    if(o?.headers?.['X-Board-Change']){
     receipts.push([o.headers['X-Board-Change'],response.status,response.headers.get('X-Board-Change-Replayed')]);
     if(${hold})await new Promise(()=>{});
    }
    return response;
   }`});
  await a.send('Page.navigate',{url:url+'/b/'+sid});
  await until(()=>a.evaluate("document.getElementById('st')?.textContent.startsWith('Онлайн:')"),'server snapshot');
  return a;
 }
 const a=await open('first');
 if(scenario==='interrupted storage'){
  // Abort the last stroke transaction as if the OS suspended IndexedDB during closure.
  await a.evaluate(`(()=>{
   const put=IDBObjectStore.prototype.put;let written=0;
   IDBObjectStore.prototype.put=function(row,...args){
    const req=put.call(this,row,...args);
    if(this.name==='changes'&&++written===${paths.length})this.transaction.abort();
    return req;
   };
  })()`);
 }
 const [left,top]=await a.evaluate("(()=>{const b=document.getElementById('wrap').getBoundingClientRect();return [Math.round(b.left+b.width/2-170),Math.round(b.top+b.height/2)]})()");
 // Remember the location relative to the board. The toolbar can change height
 // after Chrome learns that this device uses a stylus.
 const origin=await a.evaluate("document.getElementById('ovl').getBoundingClientRect().toJSON()");
 const ink=t=>t.evaluate(`(()=>{const c=document.getElementById('cv'),r=c.getBoundingClientRect(),s=c.width/r.width;
 const o=document.getElementById('ovl').getBoundingClientRect();
 const px=c.getContext('2d').getImageData((${left-origin.left}+o.left-r.left-4)*s,(${top-origin.top}+o.top-r.top-4)*s,360*s,70*s).data;
 let n=0;for(let i=0;i<px.length;i+=4)if(px[i+3]>100&&px[i]<110)n++;return n})()`);
 const blank=await ink(a);
 await a.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
 assert.equal(await a.evaluate('window.isolated=true;navigator.onLine'),false);
 for(const line of paths){
  const point=([x,y],type)=>a.send('Input.dispatchMouseEvent',{type,pointerType:'pen',button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1,x:left+x*2,y:top+y*2});
  await point(line[0],'mousePressed');
  for(const v of line.slice(1))await point(v,'mouseMoved');
  await point(line.at(-1),'mouseReleased');
 }
 const saved=await queue(a);
 if(scenario==='interrupted storage'){
  assert.equal(saved.length,paths.length-1);
  const last=await a.evaluate("Object.keys(localStorage).filter(k=>k.startsWith('pending-ink:')).map(k=>JSON.parse(localStorage[k])).sort((a,b)=>a.seq-b.seq).at(-1)");
  assert.equal(last.seq,paths.length);saved.push(last);
 }
 assert.equal(saved.length,paths.length);
 assert(saved.every(r=>JSON.parse(r.b).stroke.k==='pen'));
 const drawn=await ink(a);
 assert(drawn>blank+100);
 if(scenario==='normal'){
  // Another live window must not claim this tab's queue.
  const second=await open('concurrent');
  assert.deepEqual(await second.evaluate('receipts'),[]);
  assert.equal((await queue(second)).length,paths.length);
  await closeTab(second,debug);
 }
 if(scenario==='legacy queue'){
  // Emulate the old sessionStorage suffix. No session key survives the tab.
  await a.evaluate(`new Promise((resolve,reject)=>{
   const r=indexedDB.open('uchidoska-outbox');
   r.onsuccess=()=>{
    const db=r.result,tx=db.transaction('changes','readwrite'),store=tx.objectStore('changes');
    tx.oncomplete=()=>{db.close();resolve(true)};tx.onabort=()=>reject(tx.error);
    const q=store.getAll();q.onsuccess=()=>{for(const row of q.result){
     store.delete([row.scope,row.seq]);
     row.scope='board-outbox:student/:abcd1234:'+'b'.repeat(32);
     store.put(row);
    }};
   };
  })`);
 }
 await closeTab(a,debug);
 // Closing the offline target completely discards its sessionStorage.
 // New target is online. Let the server accept one stroke, but never deliver the ACK to the app.
 if(scenario==='lost response'){
  const b=await open('lost ACK',true);
  await until(()=>b.evaluate('receipts.length===1'),'new tab must resend the first offline stroke');
  assert.deepEqual(await b.evaluate('receipts[0]'),[saved[0].id,204,null]);
  assert.equal((await queue(b)).length,saved.length);
  assert(await ink(b)>blank+(drawn-blank)*.8,'all strokes visible before acknowledgement');
  await closeTab(b,debug);
 }
 const c=await open('restored');
 await until(async()=>!(await queue(c)).length&&await c.evaluate("!Object.keys(localStorage).some(k=>k.startsWith('pending-ink:'))"),'outbox cleanup after confirmation');
 assert.deepEqual(await c.evaluate('receipts'),saved.map((r,i)=>[r.id,204,scenario==='lost response'&&i===0?'1':null]));
 await until(async()=>Object.keys(JSON.parse(await fs.readFile(file)).strokes.p1||{}).length===paths.length,'persisted strokes');
 const state=JSON.parse(await fs.readFile(file));
 assert.deepEqual(state._acceptedChanges,saved.map(r=>r.id));
 for(const row of saved){
  const stroke=JSON.parse(row.b).stroke;
  assert.deepEqual(state.strokes.p1[stroke.id].pts,stroke.pts);
 }
 await closeTab(c,debug);
 const d=await open('confirmed');
 assert(await ink(d)>blank+(drawn-blank)*.8);
 assert.deepEqual(await d.evaluate('receipts'),[]);
 assert.deepEqual(errors,[]);
 await closeTab(d,debug);
});
}
