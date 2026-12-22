const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {chromium}=require('playwright');

test('Список листов и зимние украшения',async t=>{
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'refs-'));
 const put=(n,x)=>fs.writeFileSync(path.join(data,n+'.json'),JSON.stringify(x));
 put('_index',{students:[{id:'other1',owner:'second',name:'Тест'},{id:'group1',type:'group',members:[],owner:'tutor',name:'База'},{id:'pupil',owner:'tutor',name:'Ученик',consent:{who:'adult'}}]});
 put('_teachers',{teachers:['tutor','second'].map(id=>({id,login:id,name:'Репетитор',salt:'demo',hash:require('crypto').scryptSync('example','demo',32).toString('hex'),subjPromptDismissed:true}))});
 for(const id of ['pupil','group1','other1'])put(id,{pages:[{id:'p1',title:'12',c:1},{id:'p2',title:'13'}],folders:[{id:'f1',name:'Тема'}],strokes:{},images:{}});
 const sock=require('node:net').createServer().listen(0,'127.0.0.1');await once(sock,'listening');
 const port=sock.address().port;await new Promise(r=>sock.close(r));
 const baseURL='http://127.0.0.1:'+port;
 const server=spawn(process.execPath,[require.resolve('../server.js')],{env:{DATA_DIR:data,PORT:String(port),HOST:'127.0.0.1',ICE_SERVERS:'[]'}});
 let br;
 t.after(async()=>{await br?.close();if(server.kill())await once(server,'exit');fs.rmSync(data,{recursive:true,force:true})});
 await once(server.stdout,'data');
 br=await chromium.launch({executablePath:process.env.CHROME_PATH});
 const p=await br.newPage({baseURL,viewport:{width:1024,height:760},hasTouch:true});
 p.setDefaultTimeout(5000);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',r=>r.request().url().startsWith(baseURL+'/')?r.continue():r.abort());
 await p.route(baseURL+'/b/*',async r=>{
  const response=await r.fetch();
  const body=(await response.text()).replace('function smRx(',`
   window.winterState=()=>[snowOn,drOn,garOn,gfP,smPack(page).length,!!snowRaf];
   window.makeFigure=()=>{smRx(page,[{id:'ball',x:200,y:300,b:[30,20,10]}]);smSend(false)};
   function smRx(`);
  await r.fulfill({response,body});
 });
 await p.goto('/t');
 async function login(login){
 const res=await p.request.post('/api/login',{data:{login,password:'example'}});
 await p.evaluate(tok=>{localStorage.setItem('tok',tok);localStorage.setItem('noside','0');for(const id of ['tutor','second'])localStorage.setItem('chanSeen:'+id,'1')},(await res.json()).token);
 await p.reload();
 }
 await login('tutor');
 async function open(id){
  await p.click('#list .st[data-id="'+id+'"] span:not(.grip,.gi,.dot,.gm)');
  const f=p.frameLocator('#fr');
  await f.locator('.pg.on .pgt').filter({hasText:'12'}).waitFor();
  return f;
 }
 for(const id of ['group1','pupil']){
  const f=await open(id);
  for(const book of [false,true]){
   if(book){
    assert.ok(await p.locator('#side').isVisible());
    await p.click('#tk');
    await p.setInputFiles('#tfile',path.resolve(__dirname,'../help.pdf'));
    await p.waitForFunction(()=>document.querySelector('#tcv').width>300);
   }
   for(const width of [1024,1180,1366]){
    await p.setViewportSize({width,height:820});
    const box=await f.locator('#side').boundingBox(),frame=await p.locator('#fr').boundingBox();
    console.log(id,book,width,frame.width,box.width,box.height);
    if(frame.width<=640){
     assert.ok(box.height<=52&&Math.abs(box.width-frame.width)<2);
     assert.equal(await f.locator('#title').isVisible(),false);
     assert.ok(await f.locator('.renameSheet').isVisible());
    }
   }
   if(book){
    await f.locator('.renameSheet').tap();
    await f.locator('.mo input').fill('Лист');
    await f.locator('.mo .pri').tap();
    await f.locator('.pg.on .pgt').filter({hasText:'Лист'}).waitFor();
    await f.locator('.renameSheet').tap();
    await f.locator('.mo input').fill('12');
    await f.locator('.mo .pri').tap();
    await f.locator('.pg.on .pgt').filter({hasText:'12'}).waitFor();
    await f.locator('.fld').tap();await f.locator('.fld.open').waitFor();
    await p.click('#tclose');
   }
  }
 }
 const f=p.frameLocator('#fr');
 const act=fn=>f.locator('body').evaluate(fn);
 await act(()=>{document.querySelector('#drb').click();document.querySelector('#garb').click();window.gfPick(1)});
 await act(()=>window.makeFigure());
 await p.reload();await open('pupil');
 await p.waitForSelector('#garc:visible');
 assert.deepEqual(await act(()=>window.winterState().slice(0,5)),[true,true,true,1,1]);
 await login('second');await open('other1');
 assert.deepEqual(await act(()=>window.winterState()),[false,false,false,-1,0,false]);
 await login('tutor');await open('group1');
 assert.deepEqual(await act(()=>window.winterState().slice(0,5)),[true,true,true,1,0]);
 await act(()=>{document.querySelector('#drb').click();document.querySelector('#snowb').click();document.querySelector('#garb').click();window.gfPick(-1)});
 await p.reload();await open('pupil');
 assert.deepEqual(await act(()=>window.winterState()),[false,false,false,-1,0,false]);
 assert.deepEqual(errors,[]);
});
