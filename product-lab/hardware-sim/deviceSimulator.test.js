const test = require('node:test');
const assert = require('node:assert/strict');
const { DeviceSimulator } = require('./deviceSimulator');

const clock = (() => { let n = 0; return () => `2026-12-06T00:00:0${n++}Z`; })();

test('hardware simulator emits signed telemetry, alerts, and offline queues for all three profiles', () => {
  const cases = [
    ['nexstore-sentinel', { doorOpen: true, temperatureC: 38 }, 'temperature_high'],
    ['nexleak-guard', { waterDetected: true, batteryPct: 10 }, 'water_detected'],
    ['nexpower-watch', { voltageV: 270, currentA: 18 }, 'current_high'],
  ];
  for (const [product, reading, alert] of cases) {
    const device = new DeviceSimulator({ product, deviceId: `${product}-01`, secret: 'test-secret', clock });
    const event = device.sample(reading, { connected: false });
    assert.equal(event.delivery, 'queued');
    assert.equal(device.verify(event), true);
    assert.equal(event.alerts.some(item => item.code === alert), true);
    const drained = device.drain();
    assert.equal(drained.count, 1);
    assert.equal(device.drain().count, 0);
    const tampered = { ...event, reading: { ...event.reading, batteryPct: 99 } };
    assert.equal(device.verify(tampered), false);
  }
  assert.throws(() => new DeviceSimulator({ product: 'unknown' }), /Unknown hardware profile/);
});
