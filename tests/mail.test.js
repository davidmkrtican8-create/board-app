const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { fixture } = require('./server-fixture');

const { config, smtp, textOf } = require('./smtp-fixture');

function mailer(tls, mail = config) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const functions = source.slice(source.indexOf('function mailError('), source.indexOf('const recOf ='));
  const context = vm.createContext({ MAIL: mail, EMAIL: /^[^\s@<>",;]+@[^\s@<>",;]+\.[a-z]{2,}$/i,
    mailOn: () => true, crypto, Buffer, setTimeout, clearTimeout, require: () => tls });
  vm.runInContext(functions + '\nglobalThis.send = sendMail;', context);
  return context.send;
}

async function admin(app, body) {
  const response = await app.request('/api/admin/op', body, { 'x-admin': 'test-only-password' });
  assert.equal(response.status, 200);
  return JSON.parse(response.body);
}

test('SMTP handles fragmented multiline replies and folds long UTF-8 headers correctly', async () => {
  const transport = smtp({ fragment: true });
  const subject = 'Восстановление пароля — УчиДоска: ' + 'Подтверждение '.repeat(8);
  const text = 'Ваш код подтверждения: 123456\nВведите его в кабинете.';
  await mailer(transport)('test@example.com', subject, text);
  assert.equal(transport.sockets.length, 1);
  assert.equal(transport.sockets[0].commands[0], 'EHLO uchidoska.ru\r\n');
  assert.equal(textOf(transport.messages[0]), text);
  const header = transport.messages[0].split('\r\n\r\n')[0];
  const subjectHeader = header.match(/Subject: ([\s\S]*?)\r\nDate:/)[1];
  const words = [...subjectHeader.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
  assert.ok(words.length > 1);
  assert.ok(words.every(word => word[0].length <= 75));
  assert.equal(words.map(word => Buffer.from(word[1], 'base64').toString('utf8')).join(''), subject);
});

test('spam rejection is explicit and is not retried automatically', async () => {
  const transport = smtp({ rejectAt: 8 });
  await assert.rejects(mailer(transport)('test@example.com', 'Test', 'Test'), /ограничил отправку.*спам/);
  assert.equal(transport.sockets.length, 1);
  assert.equal(transport.sockets[0].destroyed, true);
});

test('a disconnect before DATA acceptance fails, while a disconnect at QUIT preserves success', async () => {
  const early = smtp({ closeAt: 7 });
  await assert.rejects(mailer(early)('test@example.com', 'Test', 'Test'), /прервал соединение/);
  const late = smtp({ closeAt: 9 });
  await mailer(late)('test@example.com', 'Test', 'Test');
  const network = smtp({ errorAt: 3 });
  await assert.rejects(mailer(network)('test@example.com', 'Test', 'Test'), error => {
    assert.doesNotMatch(error.message, /private credential/); return /Нет связи/.test(error.message);
  });
});

test('mail headers cannot inject extra commands or recipients', async () => {
  const transport = smtp();
  for (const recipient of ['user@example.com\r\nRCPT TO:<other@example.com>', 'bad-address']) {
    await assert.rejects(mailer(transport)(recipient, 'Test', 'Test'));
  }
  await assert.rejects(mailer(transport)('test@example.com', 'Test\r\nBcc: other@example.com', 'Test'));
  assert.equal(transport.sockets.length, 0);
});

test('SMTP account and sender address can differ; rejected configuration does not replace working settings', async t => {
  const app = fixture(t, { mail: config });
  const initial = JSON.stringify(app.context.testApi.mailConfig());
  const rejected = await admin(app, { t: 'mail-set', host: 'smtp.other.example', user: 'new-login', from: 'noreply@uchidoska.ru' });
  assert.match(rejected.error, /SMTP-ключ/);
  assert.equal(JSON.stringify(app.context.testApi.mailConfig()), initial);
  const changed = await admin(app, { t: 'mail-set', host: 'smtp.other.example', user: 'service-key-id', from: 'noreply@uchidoska.ru', pass: 'new-test-key' });
  assert.equal(changed.user, 'service-key-id');
  assert.equal(changed.from, 'noreply@uchidoska.ru');
  assert.equal(changed.set, true);
  assert.equal(changed.pass, undefined);
  assert.equal((await admin(app, { t: 'mail-set', host: 'smtp.other.example', user: 'service-key-id', from: 'bad-address', pass: 'new-test-key' })).set, undefined);
  assert.equal(app.context.testApi.mailConfig().from, 'noreply@uchidoska.ru');
});

test('legacy SMTP settings remain usable and test recipient is chosen explicitly', async t => {
  const transport = smtp();
  const app = fixture(t, { mail: config, tls: transport });
  const saved = await admin(app, { t: 'mail-set', host: config.host, user: config.user });
  assert.equal(saved.from, config.user);
  const result = await admin(app, { t: 'mail-test', to: 'recipient@example.com' });
  assert.equal(result.ok, true);
  assert.equal(result.to, 'recipient@example.com');
  assert.ok(transport.sockets[0].commands.includes('MAIL FROM:<' + config.user + '>\r\n'));
  assert.ok(transport.sockets[0].commands.includes('RCPT TO:<recipient@example.com>\r\n'));
});

test('email confirmation and one-time password recovery work end to end', async t => {
  const transport = smtp();
  const app = fixture(t, { mail: config, tls: transport });
  assert.equal((await admin(app, { t: 'email-set', email: 'owner@example.com', password: 'test-only-password' })).ok, true);
  const code = textOf(transport.messages[0]).match(/код подтверждения почты: (\d{6})/)[1];
  assert.equal((await admin(app, { t: 'email-confirm', code })).email, 'owner@example.com');
  vm.runInContext('Date.now = (() => { const now = Date.now(); return () => now + 121000; })()', app.context);
  let response = await app.request('/api/forgot', { login: 'owner@example.com' });
  assert.equal(JSON.parse(response.body).ok, true);
  await new Promise(setImmediate);
  const reset = new URL(textOf(transport.messages[1]).match(/https?:\/\/[^\s]+\/t\?reset=[^\s]+/)[0]).searchParams.get('reset');
  response = await app.request('/api/reset', { code: reset, password: 'new-test-password' });
  const result = JSON.parse(response.body);
  assert.ok(result.token);
  response = await app.request('/api/login', { login: 'admin', password: 'new-test-password' });
  assert.equal(response.status, 200);
  response = await app.request('/api/reset', { code: reset, password: 'another-test-password' });
  assert.match(JSON.parse(response.body).error, /устарела|использована/);
});

test('failed email is not confirmable; failed recovery token is removed without exposing account existence', async t => {
  const failed = smtp({ rejectAt: 8 });
  const app = fixture(t, { mail: config, tls: failed });
  const result = await admin(app, { t: 'email-set', email: 'owner@example.com', password: 'test-only-password' });
  assert.match(result.error, /ограничил отправку/);
  assert.equal(app.context.testApi.pendingEmail(), undefined);
  const code = textOf(failed.messages[0]).match(/код подтверждения почты: (\d{6})/)[1];
  assert.match((await admin(app, { t: 'email-confirm', code })).error, /Код устарел/);

  const successThenFail = smtp();
  const errors = [];
  const app2 = fixture(t, { mail: config, tls: successThenFail, console: { log() {}, error: message => errors.push(message) } });
  await admin(app2, { t: 'email-set', email: 'owner@example.com', password: 'test-only-password' });
  const goodCode = textOf(successThenFail.messages[0]).match(/код подтверждения почты: (\d{6})/)[1];
  await admin(app2, { t: 'email-confirm', code: goodCode });
  vm.runInContext('Date.now = (() => { const now = Date.now(); return () => now + 121000; })()', app2.context);
  const reject = smtp({ rejectAt: 8 });
  successThenFail.connect = reject.connect;
  const known = await app2.request('/api/forgot', { login: 'owner@example.com' });
  await new Promise(setImmediate);
  const unknown = await app2.request('/api/forgot', { login: 'missing@example.com' });
  assert.equal(known.body, unknown.body);
  assert.equal(app2.context.testApi.resetCount(), 0);
  assert.equal(errors.length, 1);
});
