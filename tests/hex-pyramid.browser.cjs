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

test('Правильная шестиугольная пирамида — модель, видимость и сохранение', async t => {
  const src=await fs.readFile(path.join(__dirname,'../board.html'),'utf8');
  const model=new Function('const DEG=Math.PI/180;'+src.slice(src.indexOf('const models={};'),src.indexOf('function newSolid('))+';return solidModel("hexpyr")')();
  assert.deepEqual(model.L,['A','B','C','D','E','F','S']);
  assert.equal(model.V.length,7);
  assert.equal(model.F.length,7);
  assert.equal(model.E.length,12);
  assert.ok(model.E.every(e=>e.f.length===2));
  const edges=model.E.map(e=>[e.a,e.b].sort((a,b)=>a-b).join('-'));
  const [sx,sy,sz]=model.V[6];
  for(let i=0;i<6;i++){
    const j=(i+1)%6,[x,y,z]=model.V[i], [u,v,w]=model.V[j];
    assert.ok(edges.includes(i+'-6')&&edges.includes([i,j].sort().join('-')));
    assert.ok(y===v&&y<sy);
    assert.ok(Math.abs(Math.hypot(x-sx,z-sz)-Math.hypot(x-u,z-w))<1e-8);
  }
  const kind='hexpyr';
  const section=new Function('m',src.slice(src.indexOf('const SEC_L='),src.indexOf('function drawSection('))+
    'return sectionPoly(m,secPoints({sec:[[0,6,.5],[2,6,.5],[4,6,.5]]},m))')(model);
  assert.equal(section.length,6);
  for(const {q:[x,y,z]} of section){
    assert.ok(Math.abs(y-(sy+model.V[0][1])/2)<1e-8);
    assert.ok(Math.abs(Math.hypot(x-sx,z-sz)-.6)<1e-8);
  }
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
    await p.addInitScript(() => {
      const C=CanvasRenderingContext2D.prototype, stroke=C.stroke, text=C.fillText;
      window.dashes=[]; window.labels=[]; window.positions=[];
      C.stroke=function(...args){
        if(this.canvas.width>400&&["#1a1a1a","#d32f2f"].includes(this.strokeStyle))window.dashes.push(this.getLineDash().length>0);
        return stroke.apply(this,args);
      };
      C.fillText=function(s,...args){
        if(/^[A-FS]$/.test(s)){window.labels.push(s);window.positions.push(args.slice(0,2))}
        return text.call(this,s,...args)
      };
    });
    await p.goto('/b/sectest');
    await p.waitForFunction(() => document.getElementById('st').textContent.includes('Онлайн'));
    bounds = await p.locator('#ovl').boundingBox();
  }
  async function saved(check) {
    for (let i = 0; i < 50; i++) {
      const objects = Object.values(JSON.parse(await fs.readFile(file, 'utf8')).strokes.p1 || {});
      const box = objects.find(o => o.k === 'solid');
      if (box && check(box, objects)) return box;
      await p.waitForTimeout(100);
    }
    assert.fail('Изменения не сохранились: ' + check + ' ' + errors.join(', '));
  }
  const screen = ([x, y]) => [bounds.x + (x + 16) * bounds.width / 1032, bounds.y + (y + 16) * bounds.width / 1032];
  async function drag(q, dx, dy) {
    const [x, y] = screen(q);
    await p.mouse.move(x, y); await p.mouse.down();
    await p.mouse.move(x + dx, y + dy, { steps: 10 }); await p.mouse.up();
  }
  await open();
  await p.click('#tshape'); await p.click('#shp [data-v="3d:' + kind + '"]');
  const size = 430 * bounds.width / 1032;
  await drag([265, 120], size, size);
  const first=await saved(o=>JSON.parse(o.s).t===kind);
  const [x,y,a,b]=first.pts,center=[(x+a)/2,(y+b)/2];
  const dashes=()=>p.evaluate(()=>window.dashes.slice(-12).filter(Boolean).length);
  assert.equal(JSON.parse(first.s).l,0);
  const start=await dashes();
  assert.ok(start>0&&start<12);
  await p.click('#tmv');
  await p.mouse.click(...screen([100,100]));
  if(process.env.PYR_SHOTS){
    const [left,top]=screen([x-15,y-15]);
    await p.screenshot({path:path.join(process.env.PYR_SHOTS,'pyramid.png'),clip:{x:left,y:top,width:size+40,height:size+40}});
  }
  await p.mouse.click(...screen(center));
  await drag(center,90,-110);
  const turned=await saved(o=>JSON.parse(o.s).p<0);
  assert.notEqual(await dashes(),start);
  assert.ok(await p.locator('#ssec').isVisible());
  assert.ok(await p.locator('#sbuild').isVisible());
  await p.click('#sletters');
  await p.waitForFunction(()=>window.labels.length>=7);
  assert.deepEqual(await p.evaluate(()=>window.labels.slice(-7)),model.L);
  await p.click('#palb');await p.click('#palp button[title="#d32f2f"]');
  await saved(o=>o.c==='#d32f2f'&&JSON.parse(o.s).l===1);
  await drag([x+10,y+10],45,36);
  const moved=await saved(o=>o.pts[0]>x+10);
  assert.equal(JSON.parse(moved.s).y,JSON.parse(turned.s).y);
  await drag(moved.pts.slice(2),65,65);
  const scaled=await saved(o=>o.pts[2]-o.pts[0]>a-x+20);
  const end=await dashes();
  const positions=await p.evaluate(()=>window.positions.slice(-7));
  await p.close();await open();
  await p.waitForFunction(()=>window.labels.length>=7);
  assert.equal(await dashes(),end);
  assert.deepEqual(await p.evaluate(()=>window.positions.slice(-7)),positions);
  assert.deepEqual(await saved(()=>true),scaled);
  assert.deepEqual(errors,[]);
});
