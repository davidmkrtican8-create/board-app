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

function watchInk() {
  const C = CanvasRenderingContext2D.prototype, paths = new WeakMap();
  window.ink = [];
  window.blue = [];
  let drawing = false;
  for (const name of ['beginPath', 'moveTo', 'lineTo', 'quadraticCurveTo', 'stroke']) {
    const orig = C[name];
    C[name] = function (...args) {
      if (name === 'beginPath') paths.delete(this);
      if (name === 'moveTo') paths.set(this, [...args]);
      if (name === 'lineTo' || name === 'quadraticCurveTo') paths.get(this)?.push(...args);
      if (name === 'stroke') {
        if (this.canvas.width>400 && this.strokeStyle==='#1a1a1a') window.blue=[];
        if (this.canvas.width>400 && this.strokeStyle==='#1565c0' && paths.has(this))
          window.blue.push({dashed:this.getLineDash().length>0,hidden:this.globalAlpha<1});
        if (this.strokeStyle === '#d32f2f' && paths.has(this) && this.canvas.width > 400) {
          if (!drawing) window.ink = [];
          window.ink.push({ path: paths.get(this), hidden: this.getLineDash().length > 0, width: this.lineWidth });
          drawing = true;
        } else drawing = false;
      }
      return orig.apply(this, args);
    };
  }
}

test('Возврат куба к исходной проекции в пределах одного перетаскивания',
  {timeout:30000},t=>sectionScenario(t,'cube','return'));
for (const kind of ['cube','box']) test('Сечение пером, поворот, открытие и автоматическая привязка — ' + kind,
  { timeout: 50000 }, t => sectionScenario(t,kind));
for (const mode of ['mouse','pen']) test('Перо, частичный ластик и пунктир на кубе — ' + mode,
  { timeout: 50000 }, t => sectionScenario(t,'cube',mode));
test('Следы и точки за контуром без выделения, два поворота и оба ластика',
  { timeout: 50000 }, t => sectionScenario(t,'cube','traces'));
test('Обычный лист и явный выбор фигуры при пересечении двух тел',
  { timeout: 35000 }, t => sectionScenario(t,'box','overlap'));
for (const mode of ['face','tail']) test('Один штрих без выделения куба — '+(mode==='face'?'на грани':'с выходом за контур'),
  { timeout: 30000 }, t => sectionScenario(t,'cube',mode));

for(const mode of ['hex','uncertain','pentagon'])test('Замкнутое сечение на рёбрах — '+mode,
  {timeout:35000},t=>sectionScenario(t,'cube',mode));
for(const kind of ['cube','box'])test('Наклонное сечение и три продолжения рёбер — '+kind,
  {timeout:35000},t=>sectionScenario(t,kind,'guides'));

for(const mode of ['partial','whole'])test('Ластик без отрыва через две линии — '+mode,
  {timeout:35000},t=>sectionScenario(t,'cube',mode));
for(const mode of ['held','straight','rubbed'])test('Шесть точек и длинные следы — '+mode,
  {timeout:40000},t=>sectionScenario(t,'cube',mode));
for(const kind of ['cube','box'])test('Метод следов, поворот, ластик и возврат — '+kind,
  {timeout:45000},t=>sectionScenario(t,kind,'sequence'));

async function sectionScenario(t,kind,mode) {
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
    if (mode) await p.addInitScript(()=>localStorage.setItem('bset',JSON.stringify({prs:true,ers:'12'})));
    await p.addInitScript(watchInk);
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
  if(mode==='overlap'){
    await p.click('#tpen');await drag([62,182],85,62);
    await p.click('#tmv');
    assert.equal(await p.locator('#planeChoice,#boxChoice').count(),0);
  }
  await p.click('#tshape'); await p.click('#shp [data-v="3d:' + kind + '"]');
  const size = (mode==='straight'||mode==='rubbed'?330:430) * bounds.width / 1032;
  await drag([265, 120], size, size);
  assert.ok(await p.locator('#tpen.on').count(),'после размещения должно включиться перо');
  const { pts: [x, y, x1, y1] } = await saved(o => JSON.parse(o.s).t === kind);
  assert.equal(await p.locator('#edone').isVisible(),false,'только что вставленная фигура выделена');
  assert.equal(await p.locator('#solidbar').isVisible(),false);
  const center = [(x+x1)/2, (y+y1)/2], r = (x1-x)/2;
  if(mode==='return'){
    const original=await saved(o=>JSON.parse(o.s).oblique===1);
    await p.click('#tmv');
    const [sx,sy]=screen(center);
    await p.mouse.move(sx,sy);await p.mouse.down();
    await p.mouse.move(sx+80,sy+40);
    await saved(o=>JSON.parse(o.s).frontOrbit);
    await p.mouse.move(sx+1,sy);await p.mouse.up();
    const restored=await saved(o=>JSON.parse(o.s).oblique===1);
    assert.deepEqual(JSON.parse(restored.s),JSON.parse(original.s));
    assert.deepEqual(errors,[]);
    return;
  }
  const cube = kind === 'cube';
  const scale = r*.95 / (cube ? Math.sqrt(3) : Math.hypot(1.35,.8,.85)) / Math.hypot(1,.52);
  const startYaw=-Math.atan(.52), startPitch=Math.atan(.43/Math.hypot(1,.52));
  const yaw=dx=>Math.round((startYaw+dx*.01)*100)/100;
  const ortho=(x,h,z,y=startYaw,p=startPitch)=>{
    const d=z*Math.cos(y)-x*Math.sin(y),sc=scale*Math.hypot(1,.52);
    return [center[0]+sc*(x*Math.cos(y)+z*Math.sin(y)),center[1]-sc*(h*Math.cos(p)-d*Math.sin(p))];
  };
  const point = (a,b) => {
    if (cube) return [center[0]+a*scale, center[1]+b*scale];
    const z=b/.43, x=a+.52*z;
    return ortho(.8*x,.22*x,.85*z);
  };
  async function write(q) {
    await p.mouse.move(...screen(q[0])); await p.mouse.down();
    for (const v of q.slice(1)) await p.mouse.move(...screen(v), { steps: 9 });
    await p.mouse.up();
  }
  await p.click('#palb'); await p.click('#palp button[title="#d32f2f"]');
  // Нерегулярный контур в проекции y=0. Вспомогательные штрихи лежат в той же плоскости.
  const contour = [[-1.52,.43],[-.91,.415],[-.62,.451],[-.23,.42],[.48,.43],[.99,.008],
    [1.52,-.43],[.84,-.454],[.1,-.416],[-.48,-.43],[-1,-.014],[-1.52,.43]];
  const read = async () => Object.values(JSON.parse(await fs.readFile(file,'utf8')).strokes.p1);
  if(mode==='partial'||mode==='whole'){
    for(const h of [-.25,.25,.85])await write([point(-1.1,h),point(.15,h)]);
    await p.click('#tmv');
    const orig=await saved(o=>o.ink3?.[0].paths.length===3);
    if(mode==='whole'){
      await p.click('#ersb');await p.getByText('Стирает объект целиком',{exact:true}).click();
    }else await p.click('#pe');
    const client=await p.context().newCDPSession(p);
    for(const [type,h] of [['mousePressed',-.25],['mouseMoved',.25],['mouseReleased',.25]]){
      const [x,y]=screen(point(-.55,h));
      await client.send('Input.dispatchMouseEvent',{type,x,y,pointerType:'pen',button:'left',
        buttons:type==='mouseReleased'?0:1,force:.5});
    }
    const erased=await saved(o=>JSON.stringify(o.ink3)!==JSON.stringify(orig.ink3));
    const paths=erased.ink3[0].paths;
    assert.deepEqual(paths.at(-1),orig.ink3[0].paths[2]);
    if(mode==='whole')assert.equal(paths.length,1);
    else assert.deepEqual(paths.map(p=>p.cuts?.length||0),[1,1,0]);
    await p.click('#tmv');await drag(center,55,0);
    assert.deepEqual((await saved(o=>JSON.parse(o.s).y===yaw(55))).ink3,erased.ink3);
    await p.close();await open();await p.click('#tmv');await drag(center,-55,0);
    assert.deepEqual((await saved(o=>JSON.parse(o.s).y===yaw(0))).ink3,erased.ink3);
    assert.deepEqual(errors,[]);return;
  }
  if(mode==='held'||mode==='straight'||mode==='rubbed'){
    const client=await p.context().newCDPSession(p);
    const at=([x,y])=>point((x-629)/129,(y-430)/129);
    const dots=[[506,295],[714,245],[826,417],[795,528],[474,615],[433,564]];
    const pen=async(type,q)=>{
      const [x,y]=screen(at(q));
      await client.send('Input.dispatchMouseEvent',{type,x,y,pointerType:'pen',button:'left',buttons:type==='mouseReleased'?0:1,force:.5});
    };
    for(const q of dots){
      await pen('mousePressed',q);
      if(mode==='rubbed')for(let i=0;i<20;i++)
        await pen('mouseMoved',[q[0]+8*Math.cos(i),q[1]+8*Math.sin(i)]);
      await pen('mouseReleased',q)
    }
    if(mode==='held'){
      const [a,b]=dots;
      await pen('mousePressed',[a[0]+2,a[1]+1]);
      for(let j=1;j<=16;j++)await pen('mouseMoved',[a[0]+(b[0]-a[0])*j/16,a[1]+(b[1]-a[1])*j/16+10*Math.sin(Math.PI*j/16)]);
      await p.waitForTimeout(540);
      await pen('mouseMoved',[b[0]+2,b[1]-1]);await pen('mouseReleased',b);
      await saved((_,list)=>list.length===8);
      const list=await read();
      assert.deepEqual(list.at(-1).pts,list.slice(1,3).flatMap(o=>o.pts.slice(0,2)));
    }else{
      for(const [a,b] of [[[115,356],[691,356]],[[691,356],[691,945]],[[691,356],[1110,1]],
        [[79,412],[1150,124]],[[290,356],[691,935]],[[691,935],[879,196]]]){
        await p.click('#tshape');await p.click('#shp [data-v="line"]');
        await write([at(a),at(b)]);
      }
    }
    for(const i of [1,3,5]){
      await p.click('#tshape');await p.click('#shp [data-v="dline"]');
      await write([at(dots[i]),at(dots[(i+1)%6])]);
    }
    const snapshot=async name=>{
      if(!process.env.SECTION_SHOTS||mode!=='straight')return;
      const [x,y]=screen([16,0]);
      const box=name.startsWith('contour')?{x:screen(center)[0]-size*.58,y:screen(center)[1]-size*.58,
        width:size*1.16,height:size*1.16}:{x,y,width:bounds.width*.8,height:bounds.height-30};
      await p.screenshot({path:path.join(process.env.SECTION_SHOTS,name+'.png'),
        clip:box});
    };
    await snapshot('traces-before');
    if(mode==='rubbed'){
      await p.click('#pe');
      for(const q of [[194,381],[396,509],[742,735]])await p.mouse.click(...screen(at(q)));
      await saved((_,list)=>list.filter(o=>o.cuts).length===3);
    }
    await p.click('#tmv');await drag(center,65,0);
    const rotated=await saved(o=>JSON.parse(o.s).y===yaw(65));
    if(mode==='rubbed'){
      const {paths}=rotated.ink3[0];
      assert.equal(paths.filter(o=>o.traceOnly).length,3);
      assert.equal(paths.filter(o=>o.contour&&o.cuts).length,3);
      assert.ok(paths.slice(0,6).every(o=>o.pts.length>4));
      await p.click('#hideTraces');await p.click('#edone');
      await drag(center,-209,23);
      const again=await saved(o=>JSON.parse(o.s).y===yaw(-144));
      assert.deepEqual(again.ink3,rotated.ink3);
      await p.close();await open();await p.click('#tmv');await drag(center,144,-23);
      assert.deepEqual((await saved(o=>JSON.parse(o.s).y===yaw(0))).ink3,rotated.ink3);
      assert.deepEqual(errors,[]);return
    }
    if(mode==='straight'){
      await p.click('#hideTraces');
      assert.deepEqual((await saved(o=>JSON.parse(o.s).hideTraces)).ink3,rotated.ink3);
      await p.click('#edone');await snapshot('contour-turned');
    }
    assert.deepEqual((await read()).map(o=>o.k),['solid']);
    const paths=rotated.ink3.flatMap(g=>g.paths);
    assert.equal(paths.length,mode==='held'?10:15);
    assert.equal(paths.filter(o=>o.d).length,3);
    if(mode==='straight'){
      const {basis:[O,U,V],ray}=rotated.ink3[0];
      const xyz=(index,j=0)=>{
        const {pts,depth}=paths[index];
        return O.map((o,k)=>o+U[k]*pts[j*2]+V[k]*pts[j*2+1]+ray[k]*depth[j]);
      };
      // Общая точка должна принадлежать обеим прямым в пространстве.
      const ab=xyz(1).map((x,k)=>x-xyz(0)[k]),ac=xyz(2).map((x,k)=>x-xyz(0)[k]);
      const normal=ab.map((_,k)=>ab[(k+1)%3]*ac[(k+2)%3]-ab[(k+2)%3]*ac[(k+1)%3]);
      assert.ok(Math.hypot(...normal)>.01);
      for(const i of [3,4,5]){
        assert.ok(Math.abs(xyz(i).reduce((s,x,k)=>s+normal[k]*(x-xyz(0)[k]),0))<1e-5,'Вершина вне плоскости');
      }
      for(const [index,i,j] of [[9,0,1],[10,4,5],[11,2,3],[12,1,2],[13,3,4],[14,5,0]]){
        const a=xyz(index),b=xyz(index,1),v=b.map((x,k)=>x-a[k]);
        for(const dot of [i,j]){
          const d=xyz(dot).map((x,k)=>x-a[k]);
          const t=d.reduce((s,x,k)=>s+x*v[k],0)/v.reduce((s,x)=>s+x*x,0);
          assert.ok(t>=-1e-5&&t<=1.00001&&Math.hypot(...d.map((x,k)=>x-t*v[k]))<1e-5,
            `Разрыв в точке ${dot} на линии ${index}`);
        }
      }
      for(const [index,k,side] of [[9,1,1],[10,2,1],[11,0,1],[12,2,-1],[13,1,-1],[14,0,-1]]){
        const {pts,depth}=paths[index];
        for(const j of [0,1]){
          const coord=O[k]+U[k]*pts[j*2]+V[k]*pts[j*2+1]+ray[k]*depth[j];
          assert.ok(Math.abs(coord-side)<.05,`След ${index} ушёл с грани: ${coord}`);
        }
      }
    }
    await p.close();await open();await p.click('#tmv');await drag(center,-65,0);
    assert.deepEqual((await saved(o=>JSON.parse(o.s).y===yaw(0))).ink3,rotated.ink3);
    if(mode==='straight'){
      assert.equal(await p.textContent('#hideTraces'),'Показать следы');
      await p.click('#edone');await snapshot('contour-front');
      await drag(center,65,0);await p.click('#hideTraces');
      assert.deepEqual((await saved(o=>JSON.parse(o.s).hideTraces===false)).ink3,rotated.ink3);
      await p.click('#edone');await snapshot('traces-turned');
    }
    assert.deepEqual(errors,[]);
    return;
  }
  if(mode==='guides'||mode==='sequence'){
    // В единицах полуосей пересекаем тело плоскостью x + .9y + .82z = .12.
    const corners=[[-1,1,.02/.82],[.04,1,-1],[1,-.06/.9,-1],
      [1,-1,.02/.82],[.20,-1,1],[-1,.30/.9,1]];
    const lines=corners.map((a,i)=>[a,corners[(i+1)%6]]);
    lines.push([[1,1,1],[-1.85,1,1]],[[1,1,1],[1,-1.65,1]],[[1,1,1],[1,1,-1.9]]);
    const project=([a,b,c])=>{
      if(!cube)return ortho(.8*a,1.35*b,.85*c);
      return [center[0]+scale*(a-.52*c),center[1]+scale*(.43*c-b)];
    };
    if(mode==='sequence'){
      // Target the stored trace in its current view, including the box's roll.
      function tracePoint(sk,i){
        const {basis:[O,U,V],paths,ray}=sk.ink3[0],path=paths[i];
        const [u,v]=path.pts,[a,b,c]=O.map((o,k)=>o+u*U[k]+v*V[k]+(ray?ray[k]*path.depth[0]:0));
        const {y,p}=JSON.parse(sk.s),[x,h,z]=cube?[a,b,c]:[-.8*b,1.35*a,.85*c];
        return ortho(x,h,z,y,p);
      }
      await write([[80,220],[94,230],[101,217]]);
      const edge=(x,h=1,y=0)=>{
        const u=(cube?1:.8)*x,v=(cube?1:1.35)*h,z=cube?1:.85;
        const d=z*Math.cos(y)-u*Math.sin(y);
        return [center[0]+scale*(u*Math.cos(y)+z*Math.sin(y)-.52*d),center[1]+scale*(.43*d-v)];
      };
      // Удержали перо снаружи, дотянули выпрямленный след до ребра.
      for(const h of [1,-1]){
        await p.mouse.move(...screen(edge(-3.2,h)));await p.mouse.down();
        await p.mouse.move(...screen(edge(-1.7,h)),{steps:12});
        await p.waitForTimeout(540);
        await p.mouse.move(...screen(edge(.7,h)),{steps:10});await p.mouse.up();
      }
      for(const [i,[a,b]] of lines.slice(0,6).entries()){
        if(i>=3){await p.click('#tshape');await p.click('#shp [data-v="dline"]')}
        await write([project(a),project(b)]);
        assert.ok(await p.locator('#tpen.on').count(),'после пунктира должно включиться перо');
      }
      await p.click('#tmv');await drag(center,65,0);
      const turned=await saved(o=>JSON.parse(o.s).y===yaw(65));
      const note=(await read()).find(o=>o.k==='pen');
      await p.click('#pe');
      await p.mouse.click(...screen(tracePoint(turned,0)));
      await p.click('#tmv');await drag(center,-110,0);
      const again=await saved(o=>JSON.parse(o.s).y===yaw(-45));
      const after=(await read()).map(o=>o.k);
      assert.deepEqual(after,['solid','pen']);
      const paths=turned.ink3[0].paths;
      assert.equal(paths.length,8);
      assert.equal(paths.filter(o=>o.d).length,3);
      assert.equal(again.ink3[0].paths[0].cuts.length,1);
      assert.deepEqual(again.ink3[0].paths.slice(1),paths.slice(1));
      await p.click('#ersb');await p.getByText('Стирает объект целиком',{exact:true}).click();
      await p.mouse.click(...screen(tracePoint(again,1)));
      const removed=await saved(o=>o.ink3[0].paths.length===7);
      assert.deepEqual(removed.ink3[0].paths.slice(1),paths.slice(2));
      await p.click('#tmv');await drag(center,93,0);
      await saved(o=>JSON.parse(o.s).y===0);
      // В этом ракурсе будущая точка на ребре находится на свободном листе.
      const spot=edge(-1,0);
      await p.click('#ersb');await p.locator('#ersp').getByText('Маленький').click();
      await p.mouse.click(...screen(spot));
      await saved((_,list)=>list.some(o=>o.k==='ers'));
      await p.click('#tmv');await drag(center,-48,0);
      const reset=await saved(o=>JSON.parse(o.s).y===yaw(0));
      assert.deepEqual(reset.ink3,removed.ink3);
      await p.close();await open();
      assert.deepEqual((await read()).filter(o=>o.k==='pen'),[note]);
      const edgeVisible=await p.evaluate(([x,y])=>{
        const cv=document.querySelector('#cv'),b=cv.getBoundingClientRect();
        const data=cv.getContext('2d').getImageData(Math.round((x-b.left)*cv.width/b.width)-2,
          Math.round((y-b.top)*cv.height/b.height)-2,5,5).data;
        return data.some((v,i)=>i%4===0&&v<80&&data[i+3]>180);
      },screen(spot));
      assert.ok(edgeVisible,'ластик на свободном листе разорвал ребро после поворота');
      await p.click('#tmv');await drag(center,65,0);
      assert.deepEqual((await saved(o=>JSON.parse(o.s).y===yaw(65))).ink3,removed.ink3);
      assert.deepEqual(errors,[]);return
    }
    for(const [i,[a,b]] of lines.entries())await write([
      project(a).map((v,k)=>v+2*Math.sin(5*i+2*k)),
      project(b).map((v,k)=>v+2*Math.cos(3*i+k))
    ]);
    await p.click('#tmv');
    const bound=await saved(o=>o.ink3?.[0].paths.length===9);
    const {basis:[O,U,V],paths,ray}=bound.ink3[0];
    for(const [i,path] of paths.entries())for(const end of [0,1]){
      const idx=end?path.pts.length-2:0;
      const [a,b,c]=O.map((v,k)=>v+U[k]*path.pts[idx]+V[k]*path.pts[idx+1]+(ray?ray[k]*path.depth[idx/2]:0));
      const actual=cube?[a,b,c]:[-b,a,c];
      assert.ok(Math.hypot(...actual.map((v,k)=>v-lines[i][end][k]))<.06);
    }
    await drag(center,121,-38);
    const turned=await saved(o=>JSON.parse(o.s).y===yaw(121));
    assert.deepEqual(turned.ink3,bound.ink3);
    await p.close();await open();await p.waitForFunction(()=>window.ink.length);
    assert.deepEqual((await read()).map(o=>o.ink3),[bound.ink3]);
    assert.deepEqual(errors,[]);
    return
  }
  if(['hex','uncertain','pentagon'].includes(mode)){
    const corners=[[-.50,-.47],[.31,-.69],[.74,.01],[.47,.50],[-.59,.58]];
    const rays=mode==='pentagon'?corners.map((a,i)=>[...a,...corners[(i+1)%5]]):mode==='hex'?[
      [-.490,-.478,.126,-.695],[.123,-.684,.734,-.102],[-.366,.700,.537,.442],
      [-.491,-.470,-.735,.194],[-.743,.193,-.365,.697],[.731,-.110,.544,.435]
    ]:[
      [-.491,-.465,.309,-.696],[.309,-.696,.765,-.240],[.755,-.250,.471,.508],
      [.471,.508,-.324,.693],[-.325,.693,-.546,.560],[-.497,-.514,-.571,.539]
    ];
    const at=(u,v)=>[center[0]+u*r,center[1]+v*r];
    await p.keyboard.down('Shift');
    for(const [a,b,c,d] of rays)await write([at(a,b),at(c,d)]);
    await p.keyboard.up('Shift');
    await p.click('#tmv');
    assert.equal(await p.locator('#planeChoice').count(),0);
    const bound=await saved(o=>o.ink3?.[0].paths.length===rays.length);
    const {basis:[O,U,V],paths,ray}=bound.ink3[0];
    if(mode==='pentagon'){
      assert.equal(ray,undefined,'для всего контура нужна одна плоскость');
      for(const [i,{pts}] of paths.entries()){
        const q=O.map((x,k)=>x+U[k]*pts[0]+V[k]*pts[1]);
        assert.equal(q.filter(v=>Math.abs(Math.abs(v)-1)<1e-5).length,2);
        assert.ok(pts.slice(-2).every((v,k)=>Math.abs(v-paths[(i+1)%5].pts[k])<1e-6));
      }
    }
    for(const {pts,depth} of paths)for(let i=0;i<pts.length;i+=2)
      for(let k=0;k<3;k++)assert.ok(Math.abs(O[k]+U[k]*pts[i]+V[k]*pts[i+1]+(ray?ray[k]*depth[i/2]:0))<=1.10);
    await drag(center,-15,-4);
    const turned=await saved(o=>JSON.parse(o.s).y===yaw(-15));
    assert.deepEqual(turned.ink3,bound.ink3);
    await p.close();await open();await p.waitForFunction(()=>window.ink.length);
    assert.deepEqual((await read()).map(o=>o.ink3),[bound.ink3]);
    assert.deepEqual(errors,[]);
    return
  }
  if(mode==='face'||mode==='tail'){
    await write([point(.05,.12),point(-.43,.34),point(mode==='tail'?-1.66:-1.16,.71)]);
    await p.click('#palb');await p.click('#palp button[title="#2e7d32"]');
    await write([point(-1.66,-.42),point(-1.59,-.34),point(-1.57,-.46)]);
    await saved((_,list)=>list.length===3);
    const [line,note]=(await read()).filter(o=>o.k==='pen');
    assert.equal(await p.locator('#edone').isVisible(),false);
    await p.click('#tmv');
    assert.equal(await p.locator('#planeChoice,#boxChoice').count(),0,'для одной видимой грани запрошена плоскость');
    await drag(center,54,-22);
    const box=await saved(o=>JSON.parse(o.s).y===yaw(54));
    assert.deepEqual(box.pts,[x,y,x1,y1]);
    assert.deepEqual((await read()).filter(o=>o.k==='pen'),[note]);
    const [{basis:[O,U,V],paths:[path]}]=box.ink3;
    assert.equal(path.pts.length,line.pts.length);
    // В исходном виде передняя грань имеет z=1. Проверяем каждый отсчёт пера в модели,
    // включая конец за контуром, и обе конечные точки, реально отрисованные после поворота.
    const expected=[];
    for(let i=0;i<line.pts.length;i+=2){
      const a=(line.pts[i]-center[0])/scale+.52,b=.43-(line.pts[i+1]-center[1])/scale;
      const model=O.map((v,k)=>v+path.pts[i]*U[k]+path.pts[i+1]*V[k]);
      assert.ok(Math.hypot(model[0]-a,model[1]-b,model[2]-1)<.00001);
      const {y,p}=JSON.parse(box.s);
      expected.push(ortho(a,b,1,y,p));
    }
    const ink=await p.evaluate(()=>window.ink);
    const ends=[ink[0].path.slice(0,2),ink.at(-1).path.slice(-2)];
    for(const i of [0,-1])assert.ok(Math.hypot(...ends.at(i).map((v,k)=>v-expected.at(i)[k]))<.01);
    assert.deepEqual(errors,[]);
    return
  }
  if(mode==='overlap'){
    const note=(await read()).find(o=>o.k==='pen');
    assert.ok(note&&!note.d&&!note.cuts);
    await p.click('#tshape'); await p.click('#shp [data-v="3d:cube"]');
    await drag([310,120],size,size);
    await saved((_,list)=>list.filter(o=>o.k==='solid').length===2);
    await p.click('#tpen');
    await write([point(-.2,.03),center,point(.2,.07)]);
    await write([point(-.1,-.05),point(.2,.06)]);
    await p.click('#tmv');
    await p.waitForSelector('#boxChoice');
    assert.ok((await read()).every(o=>!o.ink3));
    await p.locator('#boxChoice button').filter({hasText:'Куб'}).click();
    await saved((_,list)=>list.some(o=>o.ink3?.[0].paths.length===2));
    const list=await read();
    assert.equal(JSON.parse(list.find(o=>o.ink3).s).t,'cube');
    assert.equal(list.filter(o=>o.ink3).length,1);
    assert.deepEqual(list.filter(o=>o.k!=='solid'),[note]);
    assert.deepEqual(errors,[]);
    return
  }
  if(mode==='traces'){
    const q=(x,y)=>point((x-458)/143.5,(y-355)/143.5);
    const shot=async label=>{
      if(!process.env.SECTION_SHOTS)return;
      const [x,y]=screen([center[0]-1.47*r,center[1]-1.35*r]),w=2.94*r*bounds.width/1032;
      await p.mouse.move(4,4);
      await p.screenshot({path:path.join(process.env.SECTION_SHOTS,label+'.png'),clip:{x,y,width:w,height:w*.91}});
    };
    // На свободной части рамки остаётся отдельная запись. Точка ставится до проведения следа.
    await p.click('#palb'); await p.click('#palp button[title="#2e7d32"]');
    await write([q(165,455),q(193,480),q(198,450)]);
    await p.click('#palb'); await p.click('#palp button[title="#d32f2f"]');
    const width=async key=>{for(let i=0;i<4;i++)await p.keyboard.press(key)};
    await width('BracketRight');
    await p.mouse.click(...screen(q(101,272)));
    await width('BracketLeft');
    const rays=[
      [[45,272],[286,272]], [[54,284],[808,85]], [[101,272],[527,669]],
      [[527,669],[736,100]], [[527,669],[526,273]], [[526,273],[795,51]]
    ];
    for (const ray of rays)await write(ray.map(a=>q(...a)));
    await width('BracketRight');
    for (const dot of [[308,217],[545,154],[679,267],[589,507],[406,560],[735,104]])
      await p.mouse.click(...screen(q(...dot)));
    await width('BracketLeft');
    assert.equal(await p.locator('#edone').isVisible(),false);
    assert.equal(await p.locator('#solidbar').isVisible(),false);
    for(const segment of [[q(308,217),q(242,401)],[q(545,154),q(679,267)],[q(406,560),q(589,507)]]){
      await p.click('#tshape');await p.click('#shp [data-v="dline"]');
      await p.click('#palb');await p.click('#palp button[title="#1565c0"]');
      await write(segment);
    }
    await saved((_,list)=>list.length===18);
    const draft=(await read()).filter(o=>o.k==='pen'), note=draft[0];
    await shot('before');
    await p.click('#tmv');
    const shape=await saved(o=>o.ink3?.length===1);
    const group=shape.ink3[0];
    assert.equal(group.paths.length,16,'один из следов не попал в сечение');
    for(const [index,axis] of [[1,0],[5,1],[6,2]]){
      const {pts,depth}=group.paths[index],[O,U,V]=group.basis;
      for(let i=0;i<pts.length;i+=2)for(let k=0;k<3;k++)if(k!==axis)
        assert.ok(Math.abs(O[k]+U[k]*pts[i]+V[k]*pts[i+1]+group.ray[k]*depth[i/2]-1)<.05,'продолжение ушло с ребра');
    }
    assert.equal(group.paths.filter(p=>p.d).length,3);
    assert.deepEqual((await read()).filter(o=>o.k==='pen'),[note]);
    const project=(sk,path,i)=>{
      const {y,p}=JSON.parse(sk.s),[O,U,V]=sk.ink3[0].basis;
      const [a,b,c]=O.map((v,k)=>v+U[k]*path.pts[i]+V[k]*path.pts[i+1]+(path.depth?sk.ink3[0].ray[k]*path.depth[i/2]:0));
      if(!JSON.parse(sk.s).oblique)return ortho(a,b,c,y,p);
      const u=a*Math.cos(y)+c*Math.sin(y),z=c*Math.cos(y)-a*Math.sin(y);
      const v=b*Math.cos(p)-z*Math.sin(p),d=b*Math.sin(p)+z*Math.cos(p);
      return point(u-.52*d,.43*d-v);
    };
    const verify=async sk=>{
      const {ink,blue}=await p.evaluate(()=>({ink:window.ink,blue:window.blue}));
      const ends=ink.flatMap(s=>[s.path.slice(0,2),s.path.slice(-2)]);
      const dots=ink.filter(run=>run.width>9&&run.path.length===4);
      assert.equal(dots.length,7,'потеряны точки пера');
      assert.ok(dots.every(({path:[x,y,a,b]})=>Math.hypot(a-x,b-y)>0),'нулевой штрих не виден на холсте');
      for(const path of sk.ink3[0].paths.filter(o=>!o.d)){
        for(const i of [0,path.pts.length-2]){
          const [x,y]=project(sk,path,i);
          assert.ok(ends.some(([a,b])=>Math.hypot(x-a,y-b)<.05),'конец линии или точка остались на листе');
        }
      }
      assert.ok(blue.length&&blue.every(s=>s.dashed===s.hidden),'пунктир только на скрытых участках');
      // В этом ракурсе все красные продолжения могут быть на видимых гранях.
      assert.ok(ink.some(s=>!s.hidden));
      assert.ok(blue.some(s=>s.dashed)||ink.some(s=>s.hidden),'задние стороны сечения должны оставаться скрытыми');
      assert.deepEqual((await read()).filter(o=>o.k!=='solid'),[note]);
      return ink
    };
    await drag(center,31,-16);
    const turned=await saved(o=>JSON.parse(o.s).y===yaw(31));
    assert.deepEqual(turned.pts,shape.pts);
    assert.deepEqual(turned.ink3,shape.ink3);
    await verify(turned);
    await p.click('#pe');
    await shot('turned');
    const long=group.paths.find(path=>path.pts.length>4&&project(shape,path,0)[0]<q(70,0)[0]&&project(shape,path,0)[1]>q(0,280)[1]);
    const a=project(turned,long,long.pts.length-2),b=project(turned,long,0);
    const eraseAt=a.map((v,i)=>.18*v+.82*b[i]);
    await p.mouse.click(...screen(eraseAt));
    const corrected=await saved(o=>o.ink3[0].paths.some(p=>p.cuts));
    const cut=corrected.ink3[0].paths.find(path=>path.cuts);
    assert.deepEqual(cut.pts,long.pts);assert.equal(cut.cuts.length,1);
    assert.deepEqual(corrected.ink3[0].paths.filter(p=>!p.cuts),group.paths.filter(p=>p!==long));
    await p.click('#tmv');await drag(center,-65,38);
    const turnedAgain=await saved(o=>JSON.parse(o.s).y===yaw(-34));
    assert.deepEqual(turnedAgain.ink3,corrected.ink3);
    const frame=await verify(turnedAgain);
    await p.close();await open();await p.waitForFunction(()=>window.blue.length);
    assert.deepEqual(await verify(turnedAgain),frame);
    await shot('reopened');
    await p.click('#ersb');await p.getByText('Стирает объект целиком',{exact:true}).click();
    const first=group.paths[0];
    await p.mouse.click(...screen(project(turnedAgain,first,0)));
    const removed=await saved(o=>o.ink3[0].paths.length===15);
    assert.deepEqual(removed.ink3[0].paths,turnedAgain.ink3[0].paths.slice(1));
    assert.deepEqual(removed.pts,shape.pts);assert.deepEqual(removed.s,turnedAgain.s);
    await p.close();await open();await p.waitForFunction(()=>window.blue.length);
    await verify(removed);assert.deepEqual(errors,[]);
    return
  }
  if (mode) {
    const stylus = mode === 'pen', client = await p.context().newCDPSession(p);
    const draw = async coords => {
      if (!stylus) return write(coords);
      const send = (type, q, force) => {
        const [x,y] = screen(q);
        return client.send('Input.dispatchMouseEvent', { type, x,y, pointerType:'pen', button:'left',
          buttons:type === 'mouseReleased' ? 0 : 1, force });
      };
      await send('mousePressed',coords[0],.25);
      for(let i=1;i<coords.length;i++)for(let n=1;n<=10;n++){
        await send('mouseMoved',coords[i-1].map((v,k)=>v+(coords[i][k]-v)*n/10),.3+.045*n);
      }
      await send('mouseReleased',coords.at(-1),0);
    };
    await draw(contour.map(q=>point(...q)));
    // Начало на несколько пикселей левее ребра. Раньше этот штрих оставался на доске.
    await draw([point(-1.56,.43),center,point(1.09,-.30)]);
    await p.click('#pe');
    await draw([point(0,-.035),point(0,.035)]);
    assert.equal(await p.locator('#sectionDash').count(),0);
    await p.click('#tpen'); await p.click('#palb'); await p.click('#palp button[title="#1565c0"]');
    await draw([point(-1.23,.46),point(-.82,.468),point(-.44,.45)]);
    assert.equal(await p.locator('#planeChoice').count(),0);

    await saved((_,list) => list.filter(o => o.k === 'pen').length === 3);
    const drafts = (await read()).filter(o=>o.k==='pen');
    assert.equal(drafts[1].cuts.length,1);
    assert.ok(!drafts[2].d);
    if(stylus)assert.ok(drafts[2].pr?.length > 5);
    await p.click('#tmv');
    assert.equal(await p.locator('#planeChoice').count(),0);
    const bound = await saved(o=>o.ink3?.[0].paths.length===3);
    const group = bound.ink3[0];
    assert.deepEqual(group.paths[1].cuts,drafts[1].cuts);
    assert.ok(!group.paths[2].d);
    assert.ok(group.paths[2].pts.length>12);
    for (const [i,path] of group.paths.entries()) {
      path.pts.forEach((v,k) => assert.ok(Math.abs(center[k%2]+v*r-drafts[i].pts[k]) < .001));
    }
    assert.equal((await read()).length,1);
    const checkFrame = async (turned=false) => {
      const { ink, blue } = await p.evaluate(()=>({ink:window.ink,blue:window.blue}));
      assert.ok(blue.length&&blue.every(s=>s.dashed===s.hidden));
      assert.ok(blue.some(s=>s.dashed===turned),'штрих пера на ближней стороне сплошной, после разворота скрыт');
      assert.ok(ink.some(run=>run.hidden)&&ink.some(run=>!run.hidden));
      // Оба конца разреза остаются возле центра. Ни один участок не пересекает стёртое место.
      const ends = ink.flatMap(({path}) => [path.slice(0,2),path.slice(-2)]);
      const close = ends.filter(([x,y])=>Math.hypot(center[0]-x,center[1]-y)<20);
      assert.ok(close.some(([x])=>x<center[0]-3)&&close.some(([x])=>x>center[0]+3));
      for (const {path} of ink) for (let i=0;i<path.length;i+=2)
        assert.ok(Math.hypot(path[i]-center[0],path[i+1]-center[1])>4);
      return ink;
    };
    const initial = await checkFrame();
    await drag(center,314,0);
    const turned = await saved(o=>JSON.parse(o.s).y===yaw(314));
    assert.deepEqual(turned.ink3,bound.ink3);
    const after = await checkFrame(true);
    assert.notDeepEqual(after,initial);
    await p.close();await open();
    await p.waitForFunction(()=>window.blue.length);
    assert.deepEqual(await checkFrame(true),after);
    await p.click('#pe');
    // Hit the same contour in its rotated view, independently of camera pitch.
    const {basis:[O,U,V],paths:[path]}=group;
    const i=2*Math.floor(path.pts.length/16);
    const xyz=O.map((v,k)=>v+U[k]*path.pts[i]+V[k]*path.pts[i+1]);
    const camera=JSON.parse(turned.s);
    const [ex,ey]=ortho(...xyz,camera.y,camera.p);
    await write([[ex,ey-4],[ex,ey+4]]);
    const corrected = await saved(o=>o.ink3[0].paths[0].cuts?.length);
    assert.deepEqual(corrected.ink3[0].basis,group.basis);
    assert.deepEqual(corrected.ink3[0].paths[1].cuts,group.paths[1].cuts);
    assert.deepEqual(corrected.pts,turned.pts);
    assert.equal((await read()).length,1);
    await p.click('#tmv');await drag(center,40,-45);
    const again=await saved(o=>JSON.parse(o.s).p===Math.round((startPitch-.45)*100)/100);
    assert.deepEqual(again.ink3,corrected.ink3);
    assert.deepEqual(errors,[]);
    return;
  }
  if (cube) await write(contour.map(q => point(...q)));
  else for (const [start,end] of [[0,4],[4,6],[6,9],[9,11]]) {
    await write(contour.slice(start,end+1).map(q => point(...q))); // наклонная плоскость, четыре росчерка
  }
  await write([point(-.86,.21),point(-.47,.08),point(-.31,.10),point(cube ? .82 : 2.6,-.24)]);
  await write([point(-.55,-.17),point(-.22,-.06),point(-.17,.03),point(-.12,-.01),point(.35,.25)]);
  await write([[765,284],[785,320],[814,298]]);
  const count = cube ? 3 : 6;
  await saved((_,list) => list.filter(o => o.k === 'pen').length === count+1);
  const flat = (await read()).filter(o => o.k === 'pen');
  await p.click('#tmv');
  assert.equal(await p.locator('#planeChoice').count(), 0, 'Контур имеет однозначные опоры');
  const bound = await saved(o => o.ink3?.[0].paths.length === count);
  assert.equal(bound.c, '#1a1a1a');
  const { paths, basis } = bound.ink3[0];
  assert.ok(basis.every(q => Math.abs(cube ? q[1] : q[0]+.22*q[1]/1.35) < .12), JSON.stringify(basis));
  paths.forEach((s,i) => {
    assert.equal(s.c, '#d32f2f');
    assert.equal(s.pts.length, flat[i].pts.length);
    s.pts.forEach((v,k) => assert.ok(Math.abs(center[k%2]+v*r-flat[i].pts[k]) < .001));
  });
  const scene = () => p.evaluate(() => window.ink);
  const before = await scene();
  assert.ok(before.some(h => h.hidden) && before.some(h => !h.hidden));
  await drag(center, 314, 0);
  const turned = await saved(o => JSON.parse(o.s).y===yaw(314));
  assert.deepEqual(turned.ink3, bound.ink3);
  assert.deepEqual((await read()).filter(o => o.k === 'pen'), [flat[count]]);
  const after = await scene();
  assert.notDeepEqual(before, after);
  // Сравниваем протяжённую часть того же штриха. У самого силуэта возможен субпиксельный выход за грань.
  const firstRun = runs => runs.find(run => run.path.length > 24);
  assert.equal(firstRun(before).hidden, false);
  assert.equal(firstRun(after).hidden, true);
  await p.close(); await open();
  await p.waitForFunction(() => window.ink.some(o => o.hidden));
  assert.deepEqual(await scene(), after);
  await p.click('#tpen');
  await write([point(-.14,-.11),point(.03,-.06),point(.16,-.16)]);
  await write([point(.05,.13),point(.11,.06),point(.14,.08)]);
  assert.equal(await p.locator('#planeChoice').count(), 0);
  await p.click('#tmv');
  const resolved = await saved(o => o.ink3?.length === 2);
  assert.equal(resolved.ink3[1].paths.length, 2);
  assert.deepEqual(resolved.ink3[0], bound.ink3[0]);
  assert.equal(await p.locator('#planeChoice').count(), 0);
  assert.deepEqual(errors, []);
}
