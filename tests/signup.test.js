const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { fixture } = require('./server-fixture');
const { config, smtp, textOf } = require('./smtp-fixture');

const details = { name: 'Тестовый репетитор', email: 'new@example.com', password: 'signup-test-password', agree: true };
const quiet = { log() {}, error() {} };
const advance = (app, ms) => vm.runInContext('Date.now = (() => { const now = Date.now(); return () => now + ' + ms + '; })()', app.context);
const codeOf = (transport, index = transport.messages.length - 1) => textOf(transport.messages[index]).match(/код регистрации в УчиДоске: (\d{6})/)[1];
const state = app => JSON.parse(fs.readFileSync(path.join(app.data, '_signup.json'), 'utf8'));
const accounts = app => fs.existsSync(path.join(app.data, '_teachers.json')) ? JSON.parse(fs.readFileSync(path.join(app.data, '_teachers.json'), 'utf8')).teachers : [];

async function call(app, action, body, ip) {
  const response = await app.request('/api/signup/' + action, body, ip ? { 'x-forwarded-for': ip } : {});
  return { status: response.status, headers: response.headers, ...JSON.parse(response.body) };
}

test('email registration verifies the address before account creation and logs in as an isolated teacher', async t => {
  const transport = smtp(), app = fixture(t, { mail: config, tls: transport });
  const pending = await call(app, 'request', { ...details, email: ' New@Example.COM ', role: 'owner' });
  assert.equal(pending.ok, true);
  assert.equal(pending.email, details.email);
  assert.equal(accounts(app).length, 0);
  const saved = fs.readFileSync(path.join(app.data, '_signup.json'), 'utf8');
  assert.ok(state(app).pending[0].hash);
  assert.doesNotMatch(saved, /signup-test-password/);
  assert.ok(!saved.includes(codeOf(transport)));
  const confirmed = await call(app, 'confirm', { challenge: pending.challenge, code: codeOf(transport), role: 'owner' });
  assert.ok(confirmed.token);
  assert.equal(confirmed.email, details.email);
  assert.equal(confirmed.login, details.email);
  assert.equal(confirmed.role, 'teacher');
  assert.equal(accounts(app).length, 1);
  assert.ok(accounts(app)[0].emailVerifiedAt);
  assert.equal(state(app).pending.length, 0);
  const login = await app.request('/api/login', { login: 'NEW@EXAMPLE.COM', password: details.password });
  assert.equal(login.status, 200);
  const students = await app.request('/api/admin/students', undefined, { 'x-token': confirmed.token });
  assert.equal(students.status, 200);
  assert.equal(students.body, '[]');
  assert.match((await call(app, 'confirm', { challenge: pending.challenge, code: codeOf(transport) })).error, /истёк|завершена/);
});

test('existing email cannot be registered again or used to replace an existing password', async t => {
  const transport = smtp(), app = fixture(t, { mail: config, tls: transport });
  const pending = await call(app, 'request', details);
  await call(app, 'confirm', { challenge: pending.challenge, code: codeOf(transport) });
  const before = JSON.stringify(accounts(app));
  const duplicate = await call(app, 'request', { ...details, password: 'different-password' });
  assert.match(duplicate.error, /уже есть/);
  assert.equal(transport.messages.length, 1);
  assert.equal(JSON.stringify(accounts(app)), before);
});

test('confirmation attempts are limited and a resend invalidates the old code', async t => {
  const transport = smtp(), app = fixture(t, { mail: config, tls: transport });
  const pending = await call(app, 'request', details), oldCode = codeOf(transport);
  const wrong = oldCode === '111111' ? '222222' : '111111';
  for (let i = 0; i < 5; i++) assert.ok((await call(app, 'confirm', { challenge: pending.challenge, code: wrong })).error);
  assert.match((await call(app, 'confirm', { challenge: pending.challenge, code: oldCode })).error, /Слишком много/);
  assert.equal(accounts(app).length, 0);
  advance(app, 61000);
  const resent = await call(app, 'resend', { challenge: pending.challenge });
  assert.equal(resent.ok, true);
  assert.notEqual(codeOf(transport), oldCode);
  assert.match((await call(app, 'confirm', { challenge: pending.challenge, code: oldCode })).error, /неверный/);
  assert.ok((await call(app, 'confirm', { challenge: pending.challenge, code: codeOf(transport) })).token);
});

test('pending confirmation and send cooldown survive a server restart', async t => {
  const transport = smtp(), app = fixture(t, { mail: config, tls: transport });
  const pending = await call(app, 'request', details), code = codeOf(transport);
  const rebooted = fixture(t, { data: app.data, tls: transport });
  const cooldown = await call(rebooted, 'resend', { challenge: pending.challenge });
  assert.equal(cooldown.status, 429);
  assert.ok(cooldown.retryAfter > 0);
  assert.ok((await call(rebooted, 'confirm', { challenge: pending.challenge, code })).token);
});

test('expired codes never create accounts and signup input is validated before sending', async t => {
  const transport = smtp(), app = fixture(t, { mail: config, tls: transport });
  for (const invalid of [{ ...details, agree: false }, { ...details, password: 'short' }, { ...details, email: 'invalid' }, { ...details, name: '' }]) {
    assert.ok((await call(app, 'request', invalid)).error);
  }
  assert.equal(transport.messages.length, 0);
  const pending = await call(app, 'request', details);
  advance(app, 16 * 60e3);
  assert.match((await call(app, 'confirm', { challenge: pending.challenge, code: codeOf(transport) })).error, /истёк/);
  assert.equal(accounts(app).length, 0);
});

test('SMTP rejection creates no account and failed resend preserves the previous valid code', async t => {
  const failed = smtp({ rejectAt: 8 }), app = fixture(t, { mail: config, tls: failed, console: quiet });
  assert.match((await call(app, 'request', details)).error, /отправить код/);
  assert.equal(accounts(app).length, 0);
  assert.equal(state(app).pending.length, 0);
  assert.equal(failed.messages.length, 1);
  assert.equal((await call(app, 'request', details)).status, 429);

  const transport = smtp(), app2 = fixture(t, { mail: config, tls: transport, console: quiet });
  const pending = await call(app2, 'request', details), originalCode = codeOf(transport);
  advance(app2, 61000); transport.connect = smtp({ rejectAt: 8 }).connect;
  assert.match((await call(app2, 'resend', { challenge: pending.challenge })).error, /отправить код/);
  assert.ok((await call(app2, 'confirm', { challenge: pending.challenge, code: originalCode })).token);
});

test('mail quotas apply per IP and globally before sending more email', async t => {
  const transport = smtp(), app = fixture(t, { mail: config, tls: transport });
  for (let i = 0; i < 5; i++) assert.equal((await call(app, 'request', { ...details, email: 'test' + i + '@example.com' })).ok, true);
  assert.equal((await call(app, 'request', { ...details, email: 'over-limit@example.com' })).status, 429);
  assert.equal(transport.messages.length, 5);
  const globalTransport = smtp(), app2 = fixture(t, { mail: config, tls: globalTransport, env: { SIGNUP_MAIL_HOURLY_LIMIT: '2' } });
  for (let i = 0; i < 2; i++) assert.equal((await call(app2, 'request', { ...details, email: 'test' + i + '@example.com' }, '192.0.2.' + (i + 1))).ok, true);
  assert.equal((await call(app2, 'request', { ...details, email: 'over-limit@example.com' }, '192.0.2.3')).status, 429);
  assert.equal(globalTransport.messages.length, 2);
});

test('legacy login, login by linked email and invitation registration remain available', async t => {
  const transport = smtp(), app = fixture(t, { mail: config, tls: transport });
  const admin = body => app.request('/api/admin/op', body, { 'x-admin': 'test-only-password' });
  const invited = JSON.parse((await admin({ t: 'invite' })).body);
  let response = await app.request('/api/register', { code: invited.code, login: 'legacy-tutor', name: 'Legacy', password: 'legacy-test-password', agree: true });
  assert.ok(JSON.parse(response.body).token);
  response = await app.request('/api/login', { login: 'legacy-tutor', password: 'legacy-test-password' });
  assert.equal(response.status, 200);
  await admin({ t: 'email-set', email: 'owner@example.com', password: 'test-only-password' });
  const code = textOf(transport.messages[0]).match(/код подтверждения почты: (\d{6})/)[1];
  await admin({ t: 'email-confirm', code });
  response = await app.request('/api/login', { login: 'OWNER@example.com', password: 'test-only-password' });
  assert.equal(response.status, 200);
  assert.equal(JSON.parse(response.body).role, 'owner');
});
