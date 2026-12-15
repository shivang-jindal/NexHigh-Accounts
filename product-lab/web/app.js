const $ = selector => document.querySelector(selector);
const current = { exchangeOrderId: null, closePeriodId: null, closeTaskId: null, relayDeviceId: null };
let sessionToken = localStorage.getItem('nex-lab-token') || '';
let authMode = 'login';

function actor() { return { tenantId: $('#tenant').value.trim(), id: $('#user').value.trim(), role: $('#role').value }; }
function headers(requestId) { const a = actor(); return { 'Content-Type': 'application/json', 'X-Tenant-Id': a.tenantId, 'X-User-Id': a.id, 'X-Role': a.role, ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}), ...(requestId ? { 'X-Request-Id': requestId } : {}) }; }
function render(value, selector) { $(selector).textContent = JSON.stringify(value, null, 2); }
function notify(message) { const node = $('#toast'); node.textContent = message; node.classList.add('show'); clearTimeout(notify.timer); notify.timer = setTimeout(() => node.classList.remove('show'), 2600); }
async function api(method, path, data, requestId) { const response = await fetch(path, { method, headers: headers(requestId), body: method === 'GET' ? undefined : JSON.stringify(data || {}) }); const json = await response.json(); if (!response.ok) throw new Error(json.error || `Request failed (${response.status})`); return json; }
async function safe(work) { try { return await work(); } catch (error) { notify(error.message); throw error; } }

function activateSession(result) {
  sessionToken = result.token;
  localStorage.setItem('nex-lab-token', sessionToken);
  const a = result.actor;
  $('#tenant').value = a.tenantId; $('#user').value = a.id; $('#role').value = a.role;
  $('#actorLabel').textContent = `${a.tenantId} / ${a.role}`;
  $('#authGate').classList.add('hidden'); $('#appShell').classList.remove('hidden'); $('#serviceStatus').textContent = 'Local service online';
}

async function initAuth() {
  const status = await fetch('/api/auth/status').then(response => response.json());
  authMode = status.setupRequired ? 'setup' : 'login';
  $('#authTitle').textContent = authMode === 'setup' ? 'Create the local administrator' : 'Sign in to Product Lab';
  $('#authHint').textContent = authMode === 'setup' ? 'This first-run account is stored locally and can create additional product-lab users.' : 'Use your local Product Lab account. Sessions expire after eight hours.';
  $('#authSubmit').textContent = authMode === 'setup' ? 'Create administrator' : 'Sign in';
  if (sessionToken) {
    const response = await fetch('/api/auth/me', { headers: { Authorization: `Bearer ${sessionToken}` } });
    if (response.ok) return activateSession({ token: sessionToken, actor: await response.json() });
    localStorage.removeItem('nex-lab-token'); sessionToken = '';
  }
}

$('#authForm').addEventListener('submit', async event => {
  event.preventDefault(); $('#authError').textContent = '';
  const body = { tenantId: $('#authTenant').value.trim(), userId: $('#authUser').value.trim(), password: $('#authPassword').value };
  try {
    const response = await fetch(`/api/auth/${authMode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Authentication failed');
    activateSession(result);
  } catch (error) { $('#authError').textContent = error.message; }
});

document.querySelectorAll('.tab').forEach(button => button.addEventListener('click', () => { document.querySelectorAll('.tab,.panel').forEach(node => node.classList.remove('active')); button.classList.add('active'); $(`#${button.dataset.panel}`).classList.add('active'); }));
['tenant', 'user', 'role'].forEach(id => { const node = $(`#${id}`); const saved = localStorage.getItem(`nex-lab-${id}`); if (saved) node.value = saved; node.addEventListener('input', () => { localStorage.setItem(`nex-lab-${id}`, node.value); $('#actorLabel').textContent = `${$('#tenant').value} / ${$('#role').value}`; }); });
$('#actorLabel').textContent = `${$('#tenant').value} / ${$('#role').value}`;

$('#exchangeForm').addEventListener('submit', event => { event.preventDefault(); safe(async () => { const form = new FormData(event.target); const order = await api('POST', '/api/exchange/orders', { sourceOrderRef: form.get('sourceOrderRef'), buyerTenantId: form.get('buyerTenantId'), lines: [{ sku: form.get('sku'), quantity: Number(form.get('quantity')) }] }, `ui-order-${Date.now()}`); current.exchangeOrderId = order.id; await api('POST', `/api/exchange/orders/${order.id}/publish`, {}, `ui-publish-${order.id}`); render(order, '#exchangeOutput'); notify('Order snapshot created and published.'); }); });
$('#exchangeConfirm').onclick = () => safe(async () => { if (!current.exchangeOrderId) throw new Error('Create an order first.'); render(await api('POST', `/api/exchange/orders/${current.exchangeOrderId}/confirm`, {}, `ui-confirm-${current.exchangeOrderId}`), '#exchangeOutput'); notify('Buyer confirmation recorded.'); });
$('#exchangeHandoff').onclick = () => safe(async () => { if (!current.exchangeOrderId) throw new Error('Create an order first.'); render(await api('POST', `/api/exchange/orders/${current.exchangeOrderId}/handoffs`, { receiver: 'Demo receiver', carrier: 'NexRoute', location: 'Dock 1' }, `ui-handoff-${current.exchangeOrderId}`), '#exchangeOutput'); notify('Handoff evidence recorded.'); });
$('#exchangeAudit').onclick = () => safe(async () => { if (!current.exchangeOrderId) throw new Error('Create an order first.'); render(await api('GET', `/api/exchange/orders/${current.exchangeOrderId}/audit-pack`), '#exchangeOutput'); });

$('#verifyForm').addEventListener('submit', event => { event.preventDefault(); safe(async () => { const form = new FormData(event.target); const period = await api('POST', '/api/close/periods', { period: form.get('period'), reviewerId: form.get('reviewerId') }, `ui-period-${Date.now()}`); current.closePeriodId = period.id; await api('POST', `/api/close/periods/${period.id}/start`, {}, `ui-start-${period.id}`); const task = await api('POST', `/api/close/periods/${period.id}/tasks`, { controlType: 'bank', title: form.get('title'), threshold: Number(form.get('threshold')) }, `ui-task-${period.id}`); current.closeTaskId = task.id; const observation = await api('POST', `/api/close/tasks/${task.id}/observations`, { observed: 100, expected: 100, explanation: 'Verified against the source statement.', sourceRef: 'DEMO-001' }, `ui-observation-${task.id}`); render({ period, task, observation }, '#verifyOutput'); notify('Close workspace created with evidence.'); }); });
$('#verifySubmit').onclick = () => safe(async () => { if (!current.closePeriodId) throw new Error('Create a close workspace first.'); render(await api('POST', `/api/close/periods/${current.closePeriodId}/submit`, {}, `ui-submit-${current.closePeriodId}`), '#verifyOutput'); });
$('#verifyApprove').onclick = () => safe(async () => { if (!current.closePeriodId) throw new Error('Create a close workspace first.'); render(await api('POST', `/api/close/periods/${current.closePeriodId}/approve`, {}, `ui-approve-${current.closePeriodId}`), '#verifyOutput'); });
$('#verifyLock').onclick = () => safe(async () => { if (!current.closePeriodId) throw new Error('Create a close workspace first.'); render(await api('POST', `/api/close/periods/${current.closePeriodId}/lock`, {}, `ui-lock-${current.closePeriodId}`), '#verifyOutput'); });

$('#relayForm').addEventListener('submit', event => { event.preventDefault(); safe(async () => { const form = new FormData(event.target); const itemId = form.get('itemId'); await api('POST', '/api/relay/items', { itemId, quantity: Number(form.get('quantity')), version: 1, adjustmentThreshold: 2 }, `ui-item-${itemId}`); const device = await api('POST', '/api/relay/devices', { deviceId: `scanner-${Date.now()}`, scope: [itemId] }, `ui-device-${itemId}`); current.relayDeviceId = device.deviceId; const eventResult = await api('POST', `/api/relay/devices/${device.deviceId}/events`, { eventId: `ui-event-${Date.now()}`, itemId, quantity: Number(form.get('counted')), sourceVersion: 1 }); const synced = await api('POST', `/api/relay/devices/${device.deviceId}/sync`); render({ event: eventResult, synced }, '#relayOutput'); notify('Count submitted and synced.'); }); });
$('#relayRefresh').onclick = () => safe(async () => { if (!current.relayDeviceId) throw new Error('Register a device first.'); render(await api('GET', `/api/relay/devices/${current.relayDeviceId}/status`), '#relayOutput'); });

initAuth().catch(() => { $('#serviceStatus').textContent = 'Start product-lab/server.js'; $('#authError').textContent = 'The local service is unavailable.'; });
