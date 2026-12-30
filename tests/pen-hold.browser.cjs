// NODE_PATH=<папка с playwright> CHROME_PATH=<путь к Chrome> node --test tests/pen-hold.browser.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { createServer } = require('node:net');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');
test('Перо с распознаванием — удержание на точках и на пустом листе', async t => {
  const data = await fs.mkdtemp(path.join(os.tmpdir(), 'board-section-'));
  const file = path.join(data, 'sectest.json');
  await fs.writeFile(path.join(data, '_index.json'), JSON.stringify({ students: [
    { id: 'sectest', owner: 'tester', name: 'Тест', consent: { who: 'adult' } }
  ] }));
  await fs.writeFile(file, JSON.stringify({ pages: [{ id: 'p1', title: 'Геометрия', c: 1 }], strokes: {}, images: {} }));
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const server = spawn(process.execPath, [require.resolve('../server.js')], {
    env: { HOST: '127.0.0.1', PORT: String(port), DATA_DIR: data, ICE_SERVERS: '[]' }
  });
  let browser, p, bounds;
  t.after(async () => {
    await browser?.close();
    if (server.kill()) await once(server, 'exit');
    await fs.rm(data, { recursive: true, force: true });
  });
  await once(server.stdout, 'data');
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH });
  const errors = [], baseURL = 'http://127.0.0.1:' + port;
  async function open() {
    p = await browser.newPage({ baseURL, viewport: { width: 1480, height: 1040 }, colorScheme: 'light', hasTouch: true });
    p.setDefaultTimeout(4800);
    p.on('pageerror', e => errors.push(e.message));
    await p.route('**/*', r => r.request().url().startsWith(baseURL + '/') ? r.continue() : r.abort());
    await p.addInitScript(()=>localStorage.setItem('bset',JSON.stringify({snap:true})));
    const html=(await fs.readFile('board.html','utf8')).replace('function snapNow(circleOnly=false){',
      'let fired=0;window.readPen=()=>({fired,scale:view.s,list:Object.values(strokes[page]||{}).map(({id,k,c,pts})=>({id,k,c,pts}))});function snapNow(circleOnly=false){fired++;');
    await p.route('**/b/sectest',r=>r.fulfill({contentType:'text/html',body:html}));
    await p.goto('/b/sectest');
    await p.waitForFunction(() => document.getElementById('st').textContent.includes('Онлайн'));
    bounds = await p.locator('#ovl').boundingBox();
  }
  const screen = ([x, y]) => [bounds.x + (x + 16) * bounds.width / 1032, bounds.y + (y + 16) * bounds.width / 1032];
  await open();
  await p.click('#tpen');
  const client = await p.context().newCDPSession(p);
  async function draw(points,hold=false){
    const send=(type,point)=>{
      const [x,y]=screen(point);
      return client.send('Input.dispatchMouseEvent',{type,x,y,pointerType:'pen',button:'left',
        buttons:type==='mouseReleased'?0:1,force:.5});
    };
    await send('mousePressed',points[0]);
    for(const pt of points.slice(1))await send('mouseMoved',pt);
    if(hold)await p.waitForTimeout(510);
    await send('mouseReleased',points.at(-1));
  }
  const cases=[
    [200,0,20,true],[200,0,20,false],[180,80,4,true],[180,80,4,false],
    [28,0,3,true],[200,6,20,true],[200,0,20,true,false],[50,0,1,true]
  ];
  const checks=[];
  for(const [i,[dx,dy,n,dots,hold=true]] of cases.entries()){
    const points=Array.from({length:n+1},(_,j)=>[120+dx*j/n,75+i*69+dy*j/n+Math.min(10,dx*.06)*Math.sin(Math.PI*j/n)]);
    if(dots){
      await draw([points[0]]);
      const end=points.at(-1);
      // Движение при нажатии на вторую точку оставляло старую позицию таймера.
      await draw(n===1?[end,[end[0]+.25,end[1]],end]:[end]);
    }
    const read=()=>p.evaluate(()=>window.readPen());
    const before=await read();
    await draw(points,hold);
    const after=await read();
    const obj=after.list.at(-1);
    assert.equal(before.scale,after.scale);
    checks.push({before,after,obj,dots,hold});
  }
  assert.deepEqual(errors,[]);
  for(const {before,after,obj,dots,hold} of checks){
    assert.deepEqual(after.list.slice(0,-1),before.list);
    assert.equal(after.fired-before.fired,hold?1:0);
    assert.equal(obj.k,hold?'line':'pen');
    if(dots&&hold)assert.deepEqual(obj.pts,before.list.slice(-2).flatMap(x=>x.pts.slice(0,2)));
  }
});
