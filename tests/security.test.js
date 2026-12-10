const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
const sid = 'abcd1234';
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const reserved = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', '__defineGetter__'];

// Запускаем настоящий обработчик сервера с временными данными, без сети,
// таймеров, ботов и регистрации обработчиков сигналов в процессе тестов.
function fixture(t) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'uchidoska-security-'));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  fs.writeFileSync(path.join(data, '_index.json'), JSON.stringify({ students: [{ id: sid, owner: 'owner', name: 'Test' }] }));
  fs.writeFileSync(path.join(data, sid + '.json'), JSON.stringify({ pages: [{ id: 'p1', title: 'Test' }], strokes: {}, images: {} }));
  let handler;
  let image = { type: 'image/png', bytes: Buffer.from(png.split(',')[1], 'base64') };
  const transport = {
    createServer(fn) { handler = fn; return { listen() {} }; },
    get(url, options, callback) {
      const request = new EventEmitter();
      request.destroy = () => {};
      queueMicrotask(() => {
        const response = new EventEmitter();
        response.statusCode = 200;
        response.headers = { 'content-type': image.type };
        response.resume = () => {};
        callback(response);
        response.emit('data', image.bytes);
        response.emit('end');
      });
      return request;
    }
  };
  const context = vm.createContext({
    require(name) { return name === 'http' || name === 'https' ? transport : require(name); },
    __dirname: root, Buffer, URL, console,
    process: { env: { DATA_DIR: data, ADMIN_KEY: 'test-only-password' }, pid: process.pid, on() {}, exit() { throw Error('Unexpected server exit'); } },
    setInterval() {}, setTimeout() {}, clearTimeout() {}, clearInterval() {}
  });
  vm.runInContext(source + '\nglobalThis.testApi = { room };', context, { filename: 'server.js', timeout: 5000 });
  return {
    context,
    state() { return context.testApi.room(sid).s; },
    image(type, bytes) { image = { type, bytes: Buffer.from(bytes) }; },
    request(url, body, headers = {}) {
      return new Promise((resolve, reject) => {
        const req = new EventEmitter();
        Object.assign(req, { url, method: body === undefined ? 'GET' : 'POST', headers, socket: { remoteAddress: '127.0.0.1' }, destroy() {} });
        const res = new EventEmitter();
        res.writeHead = (status, responseHeaders = {}) => { res.status = status; res.headers = responseHeaders; res.headersSent = true; };
        res.end = bytes => resolve({ status: res.status, headers: res.headers, body: bytes });
        try {
          handler(req, res);
          if (body !== undefined) { req.emit('data', Buffer.from(JSON.stringify(body))); req.emit('end'); }
        } catch (error) { reject(error); }
      });
    },
    post(op) { return this.request('/api/' + sid + '/op', op); }
  };
}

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
