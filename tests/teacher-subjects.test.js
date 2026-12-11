const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { fixture } = require('./server-fixture');

test('subject preferences survive a restart and dismissal is specific to the teacher', async t => {
  const app = fixture(t);
  const owner = { 'x-admin': 'test-only-password' };
  const tutorToken = vm.runInContext(`
    T.teachers.push({ id: 'tutor1', login: 'tutor1', name: 'Test tutor' });
    saveT();
    makeToken(byId('tutor1'));
  `, app.context);
  const tutor = { 'x-token': tutorToken };
  const read = async (server, headers) => JSON.parse((await server.request('/api/admin/me', undefined, headers)).body);
  const update = async (server, headers, fields) => JSON.parse((await server.request('/api/admin/op', { t: 'mysubj', ...fields }, headers)).body);

  assert.equal((await read(app, owner)).subjPromptDismissed, false);
  assert.deepEqual(await update(app, owner, { skip: true }), { subj: null, subjPromptDismissed: true });
  assert.equal((await read(app, tutor)).subjPromptDismissed, false);
  await update(app, tutor, { subj: ['math', 'phys'] });

  const reopened = fixture(t, { data: app.data });
  assert.equal((await read(reopened, owner)).subjPromptDismissed, true);
  assert.equal((await read(reopened, owner)).subj, null);
  assert.deepEqual((await read(reopened, tutor)).subj, ['math', 'phys']);
  assert.equal((await read(reopened, tutor)).subjPromptDismissed, true);
  await update(reopened, tutor, { skip: true });
  assert.deepEqual((await read(reopened, tutor)).subj, ['math', 'phys']);
});
