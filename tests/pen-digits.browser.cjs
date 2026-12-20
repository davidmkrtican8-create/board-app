// NODE_PATH=<папка с playwright> CHROME_PATH=<путь к Chrome> node --test tests/section-pen.browser.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const { createServer } = require('node:net');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');
test('Перо с распознаванием — цифры и круг до и после удержания', async t => {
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
    await p.goto('/b/sectest');
    await p.waitForFunction(() => document.getElementById('st').textContent.includes('Онлайн'));
    bounds = await p.locator('#ovl').boundingBox();
  }
  const screen = ([x, y]) => [bounds.x + (x + 16) * bounds.width / 1032, bounds.y + (y + 16) * bounds.width / 1032];
  await open();
  await p.click('#tpen');
  const client = await p.context().newCDPSession(p);
  const loop = (a,b) => Array.from({length:41},(_,i)=>{
    const t=Math.PI-i*Math.PI/20;
    return [a*Math.cos(t),b*Math.sin(t)];
  });
  const six = [[2,-26],[-8,-20],[-15,-12],...loop(18,16).slice(0,37)];
  const nine = six.slice().reverse().map(([x,y])=>[-x,-y]);
  const shapes = [six,nine,loop(13,25),loop(55,55)];
  const expected=[];
  for(const hold of [0,520])for(const [i,pts] of shapes.entries()){
    const send=(type,[a,b])=>{
      const [x,y]=screen([110+expected.length*110+a,220+b]);
      return client.send('Input.dispatchMouseEvent',{type,x,y,pointerType:'pen',button:'left',
        buttons:type==='mouseReleased'?0:1,force:.5});
    };
    await send('mousePressed',pts[0]);
    for(const q of pts.slice(1))await send('mouseMoved',q);
    if(hold)await p.waitForTimeout(hold);
    await send('mouseReleased',pts.at(-1));
    expected.push(hold&&i===3?'ellipse':'pen');
  }
  let objects=[];
  for(let i=0;i<50&&objects.length<expected.length;i++){
    await p.waitForTimeout(100);
    objects=Object.values(JSON.parse(await fs.readFile(file,'utf8')).strokes.p1||{});
  }
  assert.deepEqual(errors,[]);
  objects.sort((a,b)=>a.pts[0]-b.pts[0]);
  assert.deepEqual(objects.map(o=>o.k),expected);
  for(const o of objects)if(o.k==='pen')assert.ok(o.pts.length>24);
});
