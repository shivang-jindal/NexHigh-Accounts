const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JsonPersistence } = require('./shared/jsonPersistence');
const { SqliteSnapshotDatabase } = require('./shared/sqlitePersistence');
const { ExchangeStore } = require('./01-nexflow-exchange/src/exchangeStore');
const { CloseStore } = require('./02-nexledger-verify/src/closeStore');
const { RelayQueue } = require('./03-nexfield-relay/src/relayQueue');
const { RepairStore } = require('./04-nexrepair-desk/src/repairStore');
const { PermitStore } = require('./05-nexpermit/src/permitStore');
const { ShareStore } = require('./06-nexshare/src/shareStore');

test('JSON persistence survives process-like reloads for all product stores', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nex-lab-'));
  const clock = () => '2026-12-06T00:00:00.000Z';
  const seller = { id: 'seller', tenantId: 'seller-co', role: 'seller' };
  const owner = { id: 'owner', tenantId: 'books-co', role: 'owner' };
  const supervisor = { id: 'supervisor', tenantId: 'warehouse-co', role: 'supervisor' };
  const exchange = new ExchangeStore({ clock, persistence: new JsonPersistence(path.join(root, 'exchange.json')) });
  const order = exchange.createOrder(seller, { sourceOrderRef: 'SO-PERSIST', buyerTenantId: 'buyer-co', lines: [{ sku: 'SKU-1', quantity: 2 }] }, 'create');
  const exchangeReloaded = new ExchangeStore({ clock, persistence: new JsonPersistence(path.join(root, 'exchange.json')) });
  assert.equal(exchangeReloaded.orders.get(order.id).sourceOrderRef, 'SO-PERSIST');
  assert.equal(exchangeReloaded.events.length, 1);
  exchangeReloaded.save();

  const close = new CloseStore({ clock, persistence: new JsonPersistence(path.join(root, 'close.json')) });
  const period = close.createPeriod(owner, { period: '2026-11', reviewerId: 'reviewer' }, 'period');
  const closeReloaded = new CloseStore({ clock, persistence: new JsonPersistence(path.join(root, 'close.json')) });
  assert.equal(closeReloaded.periodFor(owner, period.id).period, '2026-11');

  const relay = new RelayQueue({ clock, persistence: new JsonPersistence(path.join(root, 'relay.json')) });
  relay.registerItem(supervisor, { itemId: 'SKU-1', quantity: 8, version: 1 });
  const relayReloaded = new RelayQueue({ clock, persistence: new JsonPersistence(path.join(root, 'relay.json')) });
  assert.equal(relayReloaded.items.get('warehouse-co:SKU-1').quantity, 8);
  const repair = new RepairStore({ clock, persistence: new JsonPersistence(path.join(root, 'repair.json')) });
  const repairJob = repair.createJob({ id: 'operator', tenantId: 'repair-co', role: 'operator' }, { customerId: 'customer', assetSerial: 'SER-1', issue: 'No power' }, 'repair-create');
  const repairReloaded = new RepairStore({ clock, persistence: new JsonPersistence(path.join(root, 'repair.json')) });
  assert.equal(repairReloaded.jobs.get(repairJob.id).issue, 'No power');
  const permit = new PermitStore({ clock, persistence: new JsonPersistence(path.join(root, 'permit.json')) });
  const obligation = permit.create({ id: 'owner', tenantId: 'permit-co', role: 'owner' }, { title: 'Insurance renewal', dueDate: '2026-12-20' }, 'permit-create');
  const permitReloaded = new PermitStore({ clock, persistence: new JsonPersistence(path.join(root, 'permit.json')) });
  assert.equal(permitReloaded.obligations.get(obligation.id).title, 'Insurance renewal');
  const share = new ShareStore({ clock, persistence: new JsonPersistence(path.join(root, 'share.json')) });
  const asset = share.registerAsset({ id: 'operator', tenantId: 'share-co', role: 'operator' }, { label: 'Projector 1' }, 'share-asset');
  const shareReloaded = new ShareStore({ clock, persistence: new JsonPersistence(path.join(root, 'share.json')) });
  assert.equal(shareReloaded.assets.get(asset.id).label, 'Projector 1');
  assert.equal(fs.existsSync(`${path.join(root, 'exchange.json')}.bak`), true);
  fs.rmSync(root, { recursive: true, force: true });
});

test('SQLite snapshot backend commits and reloads transactional state', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nex-sqlite-'));
  const file = path.join(root, 'nex-lab.sqlite');
  const first = new SqliteSnapshotDatabase(file);
  first.snapshot('relay').save({ version: 4, events: [{ id: 'evt-1', status: 'pending' }] });
  first.close();
  const second = new SqliteSnapshotDatabase(file);
  assert.deepEqual(second.snapshot('relay').load(null), { version: 4, events: [{ id: 'evt-1', status: 'pending' }] });
  second.snapshot('relay').save({ version: 5, events: [{ id: 'evt-1', status: 'acknowledged' }] });
  assert.equal(fs.existsSync(`${file}.bak`), true);
  second.close();
  fs.rmSync(root, { recursive: true, force: true });
});
