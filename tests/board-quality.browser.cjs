// CHROME_PATH и NODE_PATH настраиваются так же, как для board-opening.browser.cjs.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {chromium}=require('playwright'),assert=require('node:assert/strict');
const crypto=require('node:crypto'),net=require('node:net');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'board-quality-'));
 const put=(name,data)=>fs.writeFileSync(path.join(dir,name+'.json'),JSON.stringify(data));
 const pass=crypto.randomUUID(),student='sample01';
 put('_teachers',{teachers:[{id:'teacher01',login:'testuser',salt:'demo',hash:crypto.scryptSync(pass,'demo',32).toString('hex')}]});
 put('_index',{students:[{id:student,owner:'owner',name:'Demo',consent:{who:'adult'}}]});
 const pages=Array.from({length:36},(_,i)=>({id:'sheet'+i,c:1,title:'Example '+i}));
 const strokes=Object.fromEntries(pages.map(pg=>[pg.id,{ink123:{k:'line',c:'#222',w:2,pts:[3,3,100,100]}}]));
 put(student,{pages,strokes,images:{}});
 const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');
 const port=socket.address().port;await new Promise(r=>socket.close(r));
 const baseURL='http://127.0.0.1:'+port;
 const server=spawn(process.execPath,['server.js'],{env:{HOST:'127.0.0.1',PORT:String(port),DATA_DIR:dir,ADMIN_KEY:pass,ICE_SERVERS:'[]'}});
 server.stderr.pipe(process.stderr);
 let br;
 try{
  await once(server.stdout,'data');
  br=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']});
  const html=fs.readFileSync('board.html','utf8')
  .replace('function startSheets(o){','function startSheets(o){window.fresh=o.firstSheet?!!o.firstSheet.data:true;')
  .replace('const sig=(to,kind,data)=>', `
    window.trial={
     frame:lessonFrame,get view(){return view},get strokes(){return strokes[page]},
     move:viewMoved,observe(paint){lesson={...lesson,paint}},
     me,call,get AU(){return AU},auStart,adaptVoice,outputRoute,openPage,
     read:()=>[page,Object.keys(strokes[page]||{}).length,sheetSession?.missing.size]
    };
    const sig=(to,kind,data)=>`);
  const errors=[];
  async function tab(id){
   const p=await br.newPage({baseURL,viewport:{width:1440,height:940}});
   p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
   p.setDefaultTimeout(16000);
   await p.route('**/*',r=>{
    const url=r.request().url();
    if(!url.startsWith(baseURL+'/'))return r.abort();
    return url.includes('/b/')?r.fulfill({contentType:'text/html',body:html}):r.continue()
   });
   await p.goto('/b/'+student+'#p=sheet'+id);
   await p.waitForFunction(()=>window.trial?.read()[1]===1);
   return p
  }
  await checkLessonViewport(await tab(0));
  await checkTextAnchor(await tab(34));
  const [a,b,c]=await Promise.all([tab(0),tab(35),tab(0)]);
  assert.equal(await b.evaluate(()=>trial.read()[0]),'sheet35');
  const box=await b.locator('#ovl').boundingBox();
  await b.mouse.move(box.x+320,box.y+215);await b.mouse.down();await b.mouse.move(box.x+462,box.y+280,{steps:6});await b.mouse.up();
  await b.waitForFunction(()=>trial.read()[1]===2);
  await a.evaluate(()=>{trial.openPage('sheet32');trial.openPage('sheet35')});
  await a.waitForFunction(()=>trial.read()[0]==='sheet35'&&trial.read()[1]===2);
  console.log('Concurrent edit & sheet choice OK');
  for(const p of [a,b,c])await p.click('#callb');
  await Promise.all([a,b,c].map(p=>p.waitForFunction(()=>trial.call.peers.size===2&&[...trial.call.peers].every(([id,p])=>p.pc.connectionState==='connected'&&trial.outputRoute(id)==='main'))));
  const pending=await a.evaluate(()=>trial.read()[2]);
  await a.waitForTimeout(4200);
  assert.ok(pending>0);assert.equal(await a.evaluate(()=>trial.read()[2]),pending);
  const routes=()=>a.evaluate(()=>[...trial.call.peers.keys()].map(trial.outputRoute));
  console.log('Three participants',await routes(),'background paused');
  // Слушатель молчит, чтобы одинаковые тестовые сигналы не считались эхом.
  await a.evaluate(()=>document.querySelector('#cmic').click());
  await a.waitForFunction(()=>!trial.call.mic);
  // Имитируем обрыв первого канала. Реальное восстановление ждёт свежих пакетов.
  await a.evaluate(()=>{const peer=[...trial.call.peers.values()][0];peer.goodSince=0;trial.auStart(peer.id)});
  await a.waitForFunction(()=>[...trial.call.peers.keys()].map(trial.outputRoute).includes('backup')).catch(async err=>{
    for(const p of [a,b,c])console.log(await p.evaluate(()=>({on:trial.AU.on.size,rx:Object.keys(trial.AU.rx).length,ctx:trial.AU.ctx?.state,events:[...trial.call.logPeers.values()].map(q=>[...q.last.keys()])})));throw err
  });
  console.log('Fallback',await routes());assert.deepEqual(await routes(),['backup','main']);
  await a.waitForFunction(()=>!trial.AU.on.size);assert.deepEqual(await routes(),['main','main']);
  console.log('Main recovered');
  const first=await a.evaluate(()=>[...trial.call.peers.keys()][0]);
  const other=(await b.evaluate(()=>trial.me))===first?b:c;
  const listener=await a.evaluate(()=>trial.me);
  await other.evaluate(()=>document.querySelector('#cmic').click());
  await a.evaluate(()=>document.querySelector('#cmic').click());
  await other.evaluate(id=>{const p=trial.call.peers.get(id);p.goodSince=0;trial.auStart(id)},listener);
  await other.waitForFunction(id=>trial.outputRoute(id)==='backup',listener);
  await other.waitForFunction(id=>!trial.AU.on.size&&trial.outputRoute(id)==='main',listener);
  console.log('Reverse fallback recovered');
  const profile=async(loss,n)=>a.evaluate(async({loss,n})=>{
   const peer=[...trial.call.peers.values()][0];
   for(let i=0;i<n;i++)trial.adaptVoice(peer,{fractionLost:loss,timestamp:performance.now()+i});
   await new Promise(r=>setTimeout(r,150));
   return peer.pc.getSenders().find(s=>s.track?.kind==='audio').getParameters().encodings[0].maxBitrate
  },{loss,n});
  assert.equal(await profile(.12,2),26000);assert.equal(await profile(.001,5),48000);
  console.log('Simulated RTCP feedback, actual sender limits 26 → 48 kb/s');
  const api='/api/admin/quality';
  const summaries='/api/admin/call-reports';
  const ordinary=await a.request.post('/api/login',{data:{login:'testuser',password:pass}});
  assert.equal(ordinary.status(),200);
  const token=(await ordinary.json()).token;
  for(const path of [api,summaries])assert.equal((await a.request.get(path,{headers:{'X-Token':token}})).status(),403);
  const response=await a.request.get(api,{headers:{'X-Admin':pass}});
  assert.equal(response.status(),200);
  const log=await response.json(),session=await a.evaluate(()=>trial.call.session);
  const rows=log.filter(x=>x.session===session);
  console.log('Events',rows.map(x=>x.event),rows.filter(x=>x.event==='sample').map(x=>[x.channel,x.route,x.fec]));
  assert.equal(new Set(rows.map(x=>x.peer)).size,2);
  assert.ok(rows.some(x=>x.event==='resumed'));assert.ok(!rows.some(x=>x.channel==='both'));
  assert.ok(!JSON.stringify(log).includes(student));assert.ok(log.some(x=>x.event==='open'));
  assert.deepEqual(errors,[]);
  for(const p of [a,b,c])await p.evaluate(()=>trial.call.on&&document.querySelector('#cend').click());
  await a.waitForFunction(n=>trial.read()[2]<n,pending);
  const report=await (await a.request.get(summaries,{headers:{'X-Admin':pass}})).json();
  assert.equal(report.total,1);
  const lines=report.items[0].rows;
  assert.equal(lines.length,6);
  assert.equal(new Set(lines.map(x=>x.session)).size,3);
  assert.ok(lines.every(x=>x.end&&x.connected!=null&&x.first!=null));
  assert.ok(lines.some(x=>x.played&&x.recovered&&x.wait!=null));
  assert.ok(!JSON.stringify(report).includes(student));
  console.log('One call, six listening directions, playback, fallback and final reports OK');
  const admin=await br.newPage({baseURL,viewport:{width:1024,height:768}});
  admin.on('pageerror',e=>errors.push(e.message));
  admin.setDefaultTimeout(7500);
  await admin.route('**/*',r=>r.request().url().startsWith(baseURL+'/')?r.continue():r.abort());
  const login=await admin.request.post('/api/login',{data:{login:'admin',password:pass}});
  assert.equal(login.status(),200);
  await admin.addInitScript(tok=>localStorage.setItem('tok',tok),(await login.json()).token);
  await admin.goto('/t');
  await admin.locator('#fmore').click();await admin.locator('#stt').click();
  await admin.getByText('Качество звонков и открытие досок',{exact:true}).click();
  const title=admin.locator('summary').filter({hasText:'слушателей 3'});
  await title.click();
  assert.match(await title.textContent(),/6 из 6/);
  await admin.getByText(/Слушатель 1 ← поток/).first().waitFor();
  const days=admin.locator('select[aria-label="День звонка по Москве"]');
  await days.selectOption({index:1});
  await admin.getByText('За этот день отчётов нет.').waitFor();
  await days.selectOption({index:0});
  await title.waitFor();
  assert.deepEqual(errors,[]);
  await admin.close();
  console.log('Owner report and date selector OK');
  console.log('Journal ACL, background resumed OK');
  await c.reload();await c.waitForFunction(()=>window.fresh===false);
  assert.deepEqual((await c.evaluate(()=>trial.read())).slice(0,2),['sheet0',1]);
  // При изменении листа сервер должен прислать свежую версию вместо подтверждения старой.
  const result=await a.request.post('/api/'+student+'/op',{data:{t:'stroke',from:'trialclient',page:'sheet0',stroke:{id:'another123',pts:[50,60,90,80],k:'line',c:'#000000',w:2}}});
  assert.equal(result.status(),204);
  await c.waitForFunction(()=>trial.read()[1]===2);
  await c.reload();await c.waitForFunction(()=>window.fresh===true&&trial.read()[1]===2);
  console.log('Unchanged and changed snapshot verification OK');
  assert.deepEqual(errors,[])
 }finally{
  await br?.close();if(server.kill())await once(server,'exit');
  fs.rmSync(dir,{recursive:true,force:true})
 }
})().catch(e=>{console.error(e);process.exitCode=1});


async function checkLessonViewport(lessonTab){
  // Render the actual lesson layer, including the accelerated scroll path.
  await lessonTab.waitForFunction(()=>document.querySelector("#ovl").width>300);
  const frames=await lessonTab.evaluate(async()=>{
   const a=window.trial,canvas=document.createElement('canvas'),camera={};
   canvas.width=1920;canvas.height=1080;
   const g=canvas.getContext('2d',{willReadFrequently:true});
   const original=a.view.s;
   function sample(width=1920){
    a.frame(g,camera,width,1080);
    const data=g.getImageData(0,0,width,1080).data;
    let left=width,top=1080,right=-1,bottom=-1;
    for(let i=0;i<data.length;i+=4){
     if(data[i]<180||data[i+1]>60||data[i+2]>60)continue;
     const x=i/4%width,y=Math.floor(i/4/width);
     left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y)
    }
    return {left,top,w:right-left+1,h:bottom-top+1}
   }
   function mark(y){
    a.strokes['mark'+y]={id:'mark'+y,k:'rect',c:'#ed0000',w:4,pts:[200,y+100,300,y+200]}
   }
   mark(0);
   Object.assign(a.view,{x:-16,y:0});
   const first=sample();
   for(let i=1;i<=600;i++){
    const id='eq'+i;
    a.strokes[id]={id,k:'text',pts:[130,1300+i*50],w:22,c:'#1565c0',s:'x² − 5x + 6 = 0'}
   }
   mark(32000);
   const expanded=sample();
   a.view.y=32000;
   const last=sample(),split=sample(840),back=sample();
   Object.assign(a.view,{s:original*1.5,x:90});
   const zoom=sample();
   let paints=0;
   a.observe(()=>paints++);
   const pan=async()=>{a.view.x+=8;a.view.y+=12;a.move();await new Promise(requestAnimationFrame)};
   await pan();paints=0;await pan();
   return {first,expanded,last,split,back,zoom,pan:sample(),paints}
  });
  await lessonTab.close();
  const {first,expanded,last,split,back,zoom,pan,paints}=frames;
  assert.ok(first.w>100);
  for(const sample of [expanded,last,back])for(const key of ['w','h','left','top'])
   assert.ok(Math.abs(sample[key]-first[key])<=1,JSON.stringify(frames));
  for(const sample of [first,split,zoom])assert.ok(sample.w>0&&Math.abs(sample.h-sample.w)<=1);
  assert.ok(Math.abs(zoom.w-first.w*1.5)<3);
  assert.ok(paints>0&&pan.top<zoom.top&&pan.left<zoom.left&&pan.w===zoom.w);
  console.log('Recording viewport, scroll, split and zoom OK');
}

async function checkTextAnchor(p){
 await p.click('#ttext');
 const box=await p.locator('#ovl').boundingBox();
 await p.mouse.click(box.x+320,box.y+270);
 const editor=p.locator('textarea.ttx');
 await editor.fill('x² + 25 = 29\n  y = 2 '+ '1234567890'.repeat(6));
 const anchor=()=>editor.evaluate(el=>{
  const r=el.getBoundingClientRect(),b=document.querySelector('#ovl').getBoundingClientRect(),v=trial.view;
  return {x:v.x+(r.left-b.left)/v.s,y:v.y+(r.top-b.top)/v.s,s:v.s,width:r.width/v.s}
 });
 const start=await anchor();
 await editor.evaluate(async el=>{
  for(const zoom of [false,true]){
   el.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:zoom?-90:90,ctrlKey:zoom,clientX:480,clientY:280}));
   await new Promise(requestAnimationFrame)
  }
 });
 const moved=await anchor();
 assert.ok(moved.s>start.s);
 for(const key of ['x','y','width'])assert.ok(Math.abs(start[key]-moved[key])<.1);
 await editor.press('Control+Enter');
 const saved=await p.evaluate(()=>Object.values(trial.strokes).find(k=>k.k==='text'));
 assert.ok(Math.abs(saved.pts[0]-start.x)<.1);
 assert.ok(saved.s.startsWith('x² + 25 = 29\n  y = 2 ')&&saved.s.split('\n').length>2);
 await p.click('#undo');await p.waitForFunction(()=>trial.read()[1]===1);
 await p.click('#redo');await p.waitForFunction(()=>trial.read()[1]===2);
 assert.deepEqual(await p.evaluate(()=>Object.values(trial.strokes).find(k=>k.k==='text').pts),saved.pts);
 await p.close();
 console.log('Text anchor, wrapping, undo and redo OK')
}
