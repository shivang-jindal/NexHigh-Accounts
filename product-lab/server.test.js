const test = require('node:test');
const assert = require('node:assert/strict');
const { createNexLabServer } = require('./server');
const { SessionAuth } = require('./shared/auth');

function headers(actor, requestId) {
  return { 'content-type': 'application/json', 'x-tenant-id': actor.tenantId, 'x-user-id': actor.id, 'x-role': actor.role, ...(requestId ? { 'x-request-id': requestId } : {}) };
}

test('Nex Product Lab service exposes all three vertical slices over HTTP', async t => {
  const server = createNexLabServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Nex Product Lab/);
  assert.equal((await fetch(`${base}/styles.css`)).status, 200);
  assert.equal((await fetch(`${base}/auth.css`)).status, 200);
  assert.equal((await fetch(`${base}/app.js`)).status, 200);
  const seller = { tenantId: 'seller-co', id: 'seller-1', role: 'seller' };
  const buyer = { tenantId: 'buyer-co', id: 'buyer-1', role: 'buyer' };
  const owner = { tenantId: 'books-co', id: 'owner-1', role: 'owner' };
  const reviewer = { tenantId: 'books-co', id: 'reviewer-1', role: 'reviewer' };
  const admin = { tenantId: 'books-co', id: 'admin-1', role: 'admin' };
  const supervisor = { tenantId: 'warehouse-co', id: 'sup-1', role: 'supervisor' };
  const operator = { tenantId: 'warehouse-co', id: 'op-1', role: 'operator' };
  async function call(method, path, actor, data, requestId) {
    const response = await fetch(base + path, { method, headers: headers(actor, requestId), body: method === 'GET' ? undefined : JSON.stringify(data || {}) });
    const json = await response.json(); return { status: response.status, json };
  }

  const health = await call('GET', '/api/health', seller);
  assert.equal(health.json.ok, true);
  const order = await call('POST', '/api/exchange/orders', seller, { sourceOrderRef: 'SO-HTTP-1', buyerTenantId: buyer.tenantId, lines: [{ sku: 'FAB-HTTP', quantity: 5 }] }, 'http-order');
  assert.equal(order.status, 200);
  await call('POST', `/api/exchange/orders/${order.json.id}/publish`, seller, {}, 'http-publish');
  assert.equal((await call('POST', `/api/exchange/orders/${order.json.id}/confirm`, buyer, {}, 'http-confirm')).json.state, 'confirmed');
  assert.equal((await call('GET', `/api/exchange/orders/${order.json.id}/audit-pack`, { tenantId: 'other-co', id: 'x', role: 'buyer' })).status, 403);

  const period = await call('POST', '/api/close/periods', owner, { period: '2026-11', reviewerId: reviewer.id }, 'http-period');
  assert.equal(period.status, 200);
  await call('POST', `/api/close/periods/${period.json.id}/start`, owner, {}, 'http-start');
  const task = await call('POST', `/api/close/periods/${period.json.id}/tasks`, owner, { controlType: 'bank', title: 'Bank close', threshold: 0 }, 'http-task');
  await call('POST', `/api/close/tasks/${task.json.id}/observations`, owner, { observed: 10, expected: 10 }, 'http-observation');
  await call('POST', `/api/close/periods/${period.json.id}/submit`, owner, {}, 'http-submit');
  await call('POST', `/api/close/periods/${period.json.id}/approve`, reviewer, {}, 'http-approve');
  assert.equal((await call('POST', `/api/close/periods/${period.json.id}/lock`, admin, {}, 'http-lock')).json.state, 'locked');

  assert.equal((await call('POST', '/api/relay/items', supervisor, { itemId: 'FAB-HTTP', quantity: 3, version: 1 }, 'http-item')).status, 200);
  await call('POST', '/api/relay/devices', operator, { deviceId: 'scanner-http', scope: ['FAB-HTTP'] }, 'http-device');
  const event = await call('POST', '/api/relay/devices/scanner-http/events', operator, { eventId: 'http-event', itemId: 'FAB-HTTP', quantity: 2, sourceVersion: 1 });
  assert.equal((await call('POST', '/api/relay/devices/scanner-http/sync', operator)).json.results[0].status, 'acknowledged');
  assert.equal(event.json.status, 'pending');
});

test('local authentication supports first-run setup, sessions, admin user creation, and logout', async t => {
  const server = createNexLabServer({ auth: new SessionAuth({ allowHeaders: false }) });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const json = async (method, path, data, token) => {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(data || {}) });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await json('GET', '/api/auth/status')).body.setupRequired, true);
  const setup = await json('POST', '/api/auth/setup', { tenantId: 'books-co', userId: 'admin-1', password: 'Strong-local-pass-123!' });
  assert.equal(setup.status, 200);
  const token = setup.body.token;
  assert.equal((await json('GET', '/api/auth/me', null, token)).body.role, 'admin');
  assert.equal((await json('POST', '/api/auth/users', { tenantId: 'books-co', userId: 'reviewer-1', role: 'reviewer', password: 'Reviewer-local-pass-123!' }, token)).status, 201);
  const login = await json('POST', '/api/auth/login', { tenantId: 'books-co', userId: 'reviewer-1', password: 'Reviewer-local-pass-123!' });
  assert.equal(login.body.actor.role, 'reviewer');
  assert.equal((await json('POST', '/api/auth/logout', {}, login.body.token)).body.ok, true);
  assert.equal((await json('GET', '/api/auth/me', null, login.body.token)).status, 401);
});

test('new product routes expose repair, permit, and shared-equipment workflows', async t => {
  const server = createNexLabServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, actor, data, requestId) {
    const response = await fetch(base + path, { method, headers: headers(actor, requestId), body: method === 'GET' ? undefined : JSON.stringify(data || {}) });
    return { status: response.status, body: await response.json() };
  }
  const operator = { tenantId: 'repair-co', id: 'operator', role: 'operator' };
  const tech = { tenantId: 'repair-co', id: 'tech', role: 'technician' };
  const customer = { tenantId: 'repair-co', id: 'customer', role: 'customer' };
  const job = await call('POST', '/api/repair/jobs', operator, { customerId: customer.id, assetSerial: 'SER-1', issue: 'No power' }, 'repair-create');
  assert.equal(job.status, 200);
  await call('POST', `/api/repair/jobs/${job.body.id}/diagnose`, tech, { findings: 'Loose connector', laborAmount: 100, parts: [] }, 'repair-diagnose');
  await call('POST', `/api/repair/jobs/${job.body.id}/approve`, customer, {}, 'repair-approve');
  await call('POST', `/api/repair/jobs/${job.body.id}/start`, tech, {}, 'repair-start');
  assert.equal((await call('POST', `/api/repair/jobs/${job.body.id}/complete`, tech, { note: 'Connector replaced.' }, 'repair-complete')).body.state, 'ready');

  const owner = { tenantId: 'permit-co', id: 'owner', role: 'owner' };
  const obligation = await call('POST', '/api/permit/obligations', owner, { title: 'Insurance renewal', dueDate: '2026-12-20' }, 'permit-create');
  await call('POST', `/api/permit/obligations/${obligation.body.id}/evidence`, owner, { name: 'Policy PDF', content: 'policy' }, 'permit-evidence');
  assert.equal((await call('POST', `/api/permit/obligations/${obligation.body.id}/complete`, owner, { note: 'Reviewed.' }, 'permit-complete')).body.state, 'complete');

  const manager = { tenantId: 'share-co', id: 'manager', role: 'operator' };
  const member = { tenantId: 'share-co', id: 'member', role: 'member' };
  const asset = await call('POST', '/api/share/assets', manager, { label: 'Projector 1' }, 'share-asset');
  const reservation = await call('POST', '/api/share/reservations', member, { assetId: asset.body.id, borrowerId: member.id, start: '2026-12-10T09:00:00Z', end: '2026-12-10T10:00:00Z' }, 'share-reserve');
  assert.equal((await call('POST', `/api/share/reservations/${reservation.body.id}/checkout`, member, {}, 'share-checkout')).body.state, 'checked_out');
});
