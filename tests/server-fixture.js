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
function fixture(t, options = {}) {
  const data = options.data || fs.mkdtempSync(path.join(os.tmpdir(), 'uchidoska-security-'));
  if (!options.data) t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  if (!options.data) fs.writeFileSync(path.join(data, '_index.json'), JSON.stringify({ students: [{ id: sid, owner: 'owner', name: 'Test' }] }));
  if (!options.data) fs.writeFileSync(path.join(data, sid + '.json'), JSON.stringify({ pages: [{ id: 'p1', title: 'Test' }], strokes: {}, images: {} }));
  if (options.mail) fs.writeFileSync(path.join(data, '_mail.json'), JSON.stringify(options.mail));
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
    require(name) {
      if (name === 'http' || name === 'https') return name === 'https' && options.https ? { ...transport, ...options.https } : transport;
      if (name === 'tls' && options.tls) return options.tls;
      if (name === 'fs' && options.fs) return options.fs;
      return name === './lessons' ? require('../lessons') : require(name);
    },
    __dirname: root, Buffer, URL, console: options.console || console,
    process: { env: { DATA_DIR: data, ADMIN_KEY: 'test-only-password', ...options.env }, pid: process.pid, on() {}, exit() { throw Error('Unexpected server exit'); } },
    setInterval() {}, setTimeout() {}, clearTimeout() {}, clearInterval() {}, setImmediate() {}
  });
  vm.runInContext(source + '\nglobalThis.testApi = { room, mailConfig: () => MAIL, pendingEmail: () => owner() && recOf(owner()).emailPend, resetCount: () => resets.size };', context, { filename: 'server.js', timeout: 5000 });
  return {
    context, data,
    state() { return context.testApi.room(sid).s; },
    image(type, bytes) { image = { type, bytes: Buffer.from(bytes) }; },
    request(url, body, headers = {}) {
      return new Promise((resolve, reject) => {
        const req = new EventEmitter();
        Object.assign(req, { url, method: body === undefined ? 'GET' : 'POST', headers, socket: { remoteAddress: '127.0.0.1' }, destroy() {} });
        const res = new EventEmitter();
        res.setHeader = (key, value) => { res.headers = { ...res.headers, [key]: value }; };
        res.writeHead = (status, responseHeaders = {}) => { res.status = status; res.headers = { ...res.headers, ...responseHeaders }; res.headersSent = true; };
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


module.exports = { fixture, sid, png, reserved };
