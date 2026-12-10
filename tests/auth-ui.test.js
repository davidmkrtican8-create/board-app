const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fixture } = require('./server-fixture');
const { config, smtp, textOf } = require('./smtp-fixture');

const html = fs.readFileSync(path.join(__dirname, '..', 'admin.html'), 'utf8');
const authFunctions = html.slice(html.indexOf('function setReg(mode)'), html.indexOf('async function load(){'));
const submitHandler = html.slice(html.indexOf("$('lf').onsubmit=async e=>"), html.indexOf("const CHAN='https://t.me/uchidoska'"));
const start = html.indexOf("(async()=>{\n const old=localStorage.getItem('adm')");
const end = html.indexOf('\n})();\n})();\n</script>', start);
const bootstrap = html.slice(start, end + '\n})();'.length);
const storage = () => { const data = new Map(); return { getItem: key => data.get(key) || null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) }; };

// Выполняем реальные обработчики формы и API. Это проверка DOM-логики,
// а не визуальная проверка браузерной раскладки.
function ui(app, options = {}) {
  const nodes = {}, reg = [], timers = new Map(); let timer = 0, token = null, loads = 0;
  for (const match of html.matchAll(/<[^/!][^>]*>/g)) {
    const tag = match[0], id = (tag.match(/\bid="([^"]+)"/) || [])[1];
    const element = { hidden: /\bhidden\b/.test(tag), disabled: false, value: '', checked: false, textContent: '', type: (tag.match(/\btype="([^"]+)"/) || [])[1] || 'text', focus() {},
      checkValidity() { return this.type !== 'email' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.value); } };
    if (id) nodes[id] = element;
    if (/class="[^"]*\breg\b/.test(tag)) reg.push(element);
  }
  for (const id of ['go', 'lglabel', 'authswitch', 'lh', 'll']) nodes[id].textContent = (html.match(new RegExp('<[^>]+\\bid="' + id + '"[^>]*>([^<]*)')) || [])[1] || '';
  const pending = options.sessionStorage || storage();
  const fetch = async (url, init) => {
    if (options.offline) throw Error('network unavailable');
    const response = await app.request(url, init && init.body ? JSON.parse(init.body) : undefined);
    return { status: response.status, ok: response.status >= 200 && response.status < 300, json: async () => JSON.parse(response.body) };
  };
  const context = vm.createContext({ nodes, document: { querySelectorAll: () => reg }, localStorage: storage(), sessionStorage: pending,
    location: { search: options.search === undefined ? '?register=1' : options.search }, history: { replaceState() {} }, URLSearchParams, fetch,
    setInterval(fn) { timers.set(++timer, fn); return timer; }, clearInterval(id) { timers.delete(id); },
    recordToken(value) { token = value; }, loaded() { loads++; }, console });
  vm.runInContext("let regMode=false,signupChallenge=null,signupTimer=0,authBusy=false,tok='',invite=null;const $=id=>nodes[id];const post=(url,body)=>fetch(url,{body:JSON.stringify(body)});const setTok=j=>recordToken(j.token);const load=async()=>loaded();\n" + authFunctions + '\n' + submitHandler, context);
  return { nodes, pending, context, token: () => token, loads: () => loads,
    start: () => vm.runInContext(bootstrap, context),
    tick: () => timers.forEach(fn => fn()),
    submit: () => nodes.lf.onsubmit({ preventDefault() {} }) };
}

function fill(form) {
  form.nodes.rn.value = 'Анна Тестовая'; form.nodes.lg.value = 'anna@example.com';
  form.nodes.pw.value = form.nodes.pw2.value = 'ui-test-password'; form.nodes.agree.checked = true;
}
const advance = (context, ms) => vm.runInContext('Date.now=(()=>{const now=Date.now();return ()=>now+' + ms + '})()', context);
const code = transport => textOf(transport.messages[transport.messages.length - 1]).match(/код регистрации в УчиДоске: (\d{6})/)[1];

test('form sends a signup code, resumes after reload, resends and signs in after confirmation', async t => {
  const transport = smtp(), app = fixture(t, { mail: config, tls: transport }), form = ui(app);
  await form.start(); fill(form); await form.submit();
  assert.equal(form.nodes.authfields.hidden, true);
  assert.equal(form.nodes.signupverify.hidden, false);
  assert.equal(form.nodes.go.textContent, 'Подтвердить и войти');
  assert.equal(form.nodes.pw.value, '');
  assert.equal(form.token(), null);
  assert.equal(transport.messages.length, 1);
  const old = code(transport), resumed = ui(app, { sessionStorage: form.pending, search: '' });
  await resumed.start();
  assert.equal(resumed.nodes.signupverify.hidden, false);
  resumed.nodes.regcode.value = old === '111111' ? '222222' : '111111'; await resumed.submit();
  assert.match(resumed.nodes.msg.textContent, /Код неверный/);
  advance(app.context, 61000); advance(resumed.context, 61000); resumed.tick();
  assert.equal(resumed.nodes.regresend.disabled, false);
  await resumed.nodes.regresend.onclick();
  assert.equal(transport.messages.length, 2);
  resumed.nodes.regcode.value = code(transport); await resumed.submit();
  assert.ok(resumed.token()); assert.equal(resumed.loads(), 1);
  assert.equal(resumed.pending.getItem('signupPending'), null);
});

test('switching registration and login preserves the correct labels and handles network errors', async t => {
  const app = fixture(t), form = ui(app, { search: '', offline: true });
  await form.start();
  assert.equal(form.nodes.go.textContent, 'Войти');
  form.nodes.authswitch.onclick();
  assert.equal(form.nodes.lg.type, 'email'); assert.equal(form.nodes.lglabel.textContent, 'Почта');
  fill(form); await form.submit();
  assert.match(form.nodes.msg.textContent, /Нет связи/);
  assert.equal(form.nodes.go.disabled, false); assert.equal(form.nodes.authswitch.disabled, false);
  form.nodes.authswitch.onclick();
  assert.equal(form.nodes.go.textContent, 'Войти'); assert.equal(form.nodes.lg.type, 'text');
  assert.equal(form.nodes.lglabel.textContent, 'Логин или почта');
});

test('new signup form rejects mismatched passwords and missing consent before sending email', async t => {
  const transport = smtp(), form = ui(fixture(t, { mail: config, tls: transport }));
  await form.start(); fill(form); form.nodes.pw2.value = 'different-password'; await form.submit();
  assert.match(form.nodes.msg.textContent, /не совпадают/);
  form.nodes.pw2.value = form.nodes.pw.value; form.nodes.agree.checked = false; await form.submit();
  assert.match(form.nodes.msg.textContent, /согласие/);
  assert.equal(transport.messages.length, 0);
});
