const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { ExchangeStore } = require('./01-nexflow-exchange/src/exchangeStore');
const { CloseStore } = require('./02-nexledger-verify/src/closeStore');
const { RelayQueue } = require('./03-nexfield-relay/src/relayQueue');
const { RepairStore } = require('./04-nexrepair-desk/src/repairStore');
const { PermitStore } = require('./05-nexpermit/src/permitStore');
const { ShareStore } = require('./06-nexshare/src/shareStore');
const { SqliteSnapshotDatabase, legacyJson } = require('./shared/sqlitePersistence');
const { SessionAuth } = require('./shared/auth');

async function body(req) {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method)) return {};
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (_) { throw new Error('Request body must be valid JSON'); }
}

function send(res, status, payload) {
  const output = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(output);
}

function requestId(req) { return String(req.headers['x-request-id'] || '').trim() || undefined; }

function createNexLabServer({ dataDir = null, exchange, close, relay, repair, permit, share, auth } = {}) {
  const storage = dataDir ? new SqliteSnapshotDatabase(path.join(dataDir, 'nex-lab.sqlite')) : null;
  const persistence = name => storage ? storage.snapshot(name, { legacy: legacyJson(path.join(dataDir, `${name}.json`)) }) : null;
  auth ||= new SessionAuth({ filePath: dataDir ? path.join(dataDir, 'users.json') : null, allowHeaders: !dataDir });
  exchange ||= new ExchangeStore({ persistence: persistence('exchange') });
  close ||= new CloseStore({ persistence: persistence('close') });
  relay ||= new RelayQueue({ persistence: persistence('relay') });
  repair ||= new RepairStore({ persistence: persistence('repair') });
  permit ||= new PermitStore({ persistence: persistence('permit') });
  share ||= new ShareStore({ persistence: persistence('share') });
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && ['/', '/index.html', '/app.js', '/styles.css', '/auth.css'].includes(url.pathname)) {
        const asset = url.pathname === '/' || url.pathname === '/index.html' ? 'index.html' : url.pathname.slice(1);
        const types = { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'styles.css': 'text/css; charset=utf-8', 'auth.css': 'text/css; charset=utf-8' };
        res.writeHead(200, { 'Content-Type': types[asset], 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(path.join(__dirname, 'web', asset)));
      }
      const parts = url.pathname.split('/').filter(Boolean);
      const data = await body(req);
      let result;

      if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'health') {
        return send(res, 200, { ok: true, service: 'nex-product-lab', version: 1 });
      }

      if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'auth' && parts[2] === 'status') return send(res, 200, auth.status());
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'auth' && parts[2] === 'setup') {
        if (!auth.status().setupRequired) throw new Error('Initial setup has already been completed');
        const actor = auth.createUser({ ...data, role: 'admin' });
        return send(res, 200, { ...auth.login({ tenantId: actor.tenantId, userId: actor.id, password: data.password }), setupComplete: true });
      }
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'auth' && parts[2] === 'login') return send(res, 200, auth.login(data));

      const actor = auth.authenticate(req);
      if (req.method === 'GET' && parts[0] === 'api' && parts[1] === 'auth' && parts[2] === 'me') return send(res, 200, actor);
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'auth' && parts[2] === 'logout') { auth.logout(req); return send(res, 200, { ok: true }); }
      if (req.method === 'POST' && parts[0] === 'api' && parts[1] === 'auth' && parts[2] === 'users') {
        if (actor.role !== 'admin') throw new Error('Admin role required');
        return send(res, 201, auth.createUser(data));
      }

      if (parts[0] === 'api' && parts[1] === 'exchange') {
        if (req.method === 'POST' && parts[2] === 'orders' && parts.length === 3) result = exchange.createOrder(actor, data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'orders' && parts[4] === 'publish') result = exchange.publish(actor, parts[3], requestId(req));
        else if (req.method === 'POST' && parts[2] === 'orders' && parts[4] === 'confirm') result = exchange.confirm(actor, parts[3], data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'orders' && parts[4] === 'discrepancies') result = exchange.recordDiscrepancy(actor, parts[3], data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'orders' && parts[4] === 'handoffs') result = exchange.recordHandoff(actor, parts[3], data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'orders' && parts[4] === 'close') result = exchange.closeOrder(actor, parts[3], requestId(req));
        else if (req.method === 'POST' && parts[2] === 'discrepancies' && parts[4] === 'resolve') result = exchange.resolveDiscrepancy(actor, parts[3], data, requestId(req));
        else if (req.method === 'GET' && parts[2] === 'orders' && parts[4] === 'audit-pack') result = exchange.auditPack(actor, parts[3]);
      } else if (parts[0] === 'api' && parts[1] === 'close') {
        if (req.method === 'POST' && parts[2] === 'periods' && parts.length === 3) result = close.createPeriod(actor, data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'periods' && parts[4] === 'start') result = close.start(actor, parts[3], requestId(req));
        else if (req.method === 'POST' && parts[2] === 'periods' && parts[4] === 'tasks') result = close.addTask(actor, parts[3], data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'tasks' && parts[4] === 'observations') result = close.recordObservation(actor, parts[3], data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'tasks' && parts[4] === 'evidence') result = close.addEvidence(actor, parts[3], data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'periods' && parts[4] === 'submit') result = close.submitForReview(actor, parts[3], requestId(req));
        else if (req.method === 'POST' && parts[2] === 'periods' && parts[4] === 'approve') result = close.approve(actor, parts[3], requestId(req));
        else if (req.method === 'POST' && parts[2] === 'periods' && parts[4] === 'lock') result = close.lock(actor, parts[3], requestId(req));
        else if (req.method === 'POST' && parts[2] === 'periods' && parts[4] === 'reopen') result = close.reopen(actor, parts[3], data.reason, requestId(req));
        else if (req.method === 'GET' && parts[2] === 'periods' && parts[4] === 'close-pack') result = close.closePack(actor, parts[3]);
      } else if (parts[0] === 'api' && parts[1] === 'relay') {
        if (req.method === 'POST' && parts[2] === 'items' && parts.length === 3) result = relay.registerItem(actor, data);
        else if (req.method === 'POST' && parts[2] === 'devices' && parts.length === 3) result = relay.registerDevice(actor, data.deviceId, data.scope);
        else if (req.method === 'POST' && parts[2] === 'devices' && parts[4] === 'events') result = relay.enqueue(actor, parts[3], data);
        else if (req.method === 'POST' && parts[2] === 'devices' && parts[4] === 'sync') result = relay.sync(actor, parts[3]);
        else if (req.method === 'POST' && parts[2] === 'events' && parts[4] === 'approve') result = relay.approve(actor, parts[3], data.note);
        else if (req.method === 'POST' && parts[2] === 'events' && parts[4] === 'retry') result = relay.retry(actor, parts[3], data.quantity);
        else if (req.method === 'GET' && parts[2] === 'devices' && parts[4] === 'status') result = relay.status(actor, parts[3]);
      } else if (parts[0] === 'api' && parts[1] === 'repair') {
        if (req.method === 'POST' && parts[2] === 'jobs' && parts.length === 3) result = repair.createJob(actor, data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'jobs' && parts[4] === 'diagnose') result = repair.diagnose(actor, parts[3], data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'jobs' && parts[4] === 'approve') result = repair.approveEstimate(actor, parts[3], requestId(req));
        else if (req.method === 'POST' && parts[2] === 'jobs' && parts[4] === 'start') result = repair.startRepair(actor, parts[3], requestId(req));
        else if (req.method === 'POST' && parts[2] === 'jobs' && parts[4] === 'complete') result = repair.complete(actor, parts[3], data.note, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'jobs' && parts[4] === 'collect') result = repair.collect(actor, parts[3], requestId(req));
        else if (req.method === 'GET' && parts[2] === 'jobs' && parts[4] === 'warranty') result = repair.warrantyStatus(actor, parts[3], url.searchParams.get('asOf') || undefined);
      } else if (parts[0] === 'api' && parts[1] === 'permit') {
        if (req.method === 'POST' && parts[2] === 'obligations' && parts.length === 3) result = permit.create(actor, data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'obligations' && parts[4] === 'evidence') result = permit.attachEvidence(actor, parts[3], data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'obligations' && parts[4] === 'complete') result = permit.complete(actor, parts[3], data.note, requestId(req));
        else if (req.method === 'GET' && parts[2] === 'dashboard') result = permit.dashboard(actor, url.searchParams.get('asOf') || undefined);
        else if (req.method === 'GET' && parts[2] === 'obligations' && parts[4] === 'status') result = permit.status(actor, parts[3], url.searchParams.get('asOf') || undefined);
      } else if (parts[0] === 'api' && parts[1] === 'share') {
        if (req.method === 'POST' && parts[2] === 'assets' && parts.length === 3) result = share.registerAsset(actor, data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'reservations' && parts.length === 3) result = share.reserve(actor, data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'reservations' && parts[4] === 'checkout') result = share.checkout(actor, parts[3], requestId(req));
        else if (req.method === 'POST' && parts[2] === 'reservations' && parts[4] === 'return') result = share.returnAsset(actor, parts[3], data, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'assets' && parts[4] === 'maintenance') result = share.scheduleMaintenance(actor, parts[3], data.note, requestId(req));
        else if (req.method === 'POST' && parts[2] === 'assets' && parts[4] === 'release') result = share.releaseMaintenance(actor, parts[3], requestId(req));
      }

      if (result === undefined) return send(res, 404, { error: 'Route not found' });
      return send(res, 200, result);
    } catch (error) {
      const status = error.statusCode || (/required|boundary|denied|role|access|not registered/i.test(error.message) ? 403 : 400);
      return send(res, status, { error: error.message || 'Request failed' });
    }
  });
  if (storage) server.on('close', () => storage.close());
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 4310);
  const dataDir = process.env.NEX_LAB_DATA_DIR || path.join(__dirname, 'data');
  createNexLabServer({ dataDir }).listen(port, '127.0.0.1', () => console.log(`Nex Product Lab listening on http://127.0.0.1:${port}`));
}

module.exports = { createNexLabServer };
