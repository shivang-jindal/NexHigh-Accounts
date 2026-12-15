const crypto = require('node:crypto');
const { id, clone } = require('../shared/tenant');

const PROFILES = {
  'nexstore-sentinel': {
    required: ['doorOpen', 'temperatureC'],
    validate: reading => reading.doorOpen === true || reading.doorOpen === false,
    alerts: reading => [
      reading.doorOpen ? { code: 'door_open', severity: 'info' } : null,
      Number(reading.temperatureC) > 35 ? { code: 'temperature_high', severity: 'warning' } : null,
    ].filter(Boolean),
  },
  'nexleak-guard': {
    required: ['waterDetected', 'batteryPct'],
    validate: reading => reading.waterDetected === true || reading.waterDetected === false,
    alerts: reading => [
      reading.waterDetected ? { code: 'water_detected', severity: 'critical' } : null,
      Number(reading.batteryPct) < 15 ? { code: 'battery_low', severity: 'warning' } : null,
    ].filter(Boolean),
  },
  'nexpower-watch': {
    required: ['voltageV', 'currentA'],
    validate: reading => Number(reading.voltageV) >= 0 && Number(reading.currentA) >= 0,
    alerts: reading => [
      Number(reading.voltageV) > 260 ? { code: 'voltage_high', severity: 'warning' } : null,
      Number(reading.currentA) > 16 ? { code: 'current_high', severity: 'critical' } : null,
    ].filter(Boolean),
  },
};

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

class DeviceSimulator {
  constructor({ product, deviceId = id('device'), secret = crypto.randomBytes(32).toString('hex'), clock = () => new Date().toISOString() } = {}) {
    if (!PROFILES[product]) throw new Error(`Unknown hardware profile: ${product}`);
    this.profile = product;
    this.deviceId = deviceId;
    this.secret = secret;
    this.clock = clock;
    this.sequence = 0;
    this.queue = [];
  }

  sample(reading, { connected = true } = {}) {
    const profile = PROFILES[this.profile];
    for (const key of profile.required) if (!(key in (reading || {}))) throw new Error(`Missing sensor field: ${key}`);
    if (!profile.validate(reading)) throw new Error('Invalid sensor reading');
    const payload = {
      schema: 'nex.telemetry.v1', deviceId: this.deviceId, product: this.profile,
      sequence: ++this.sequence, recordedAt: this.clock(), reading: clone(reading),
      alerts: profile.alerts(reading),
    };
    const envelope = { ...payload, signature: crypto.createHmac('sha256', this.secret).update(canonical(payload)).digest('hex') };
    if (connected) return envelope;
    this.queue.push(envelope);
    return { ...envelope, delivery: 'queued' };
  }

  drain() {
    const queued = this.queue.splice(0).map(clone);
    return { deviceId: this.deviceId, count: queued.length, events: queued };
  }

  verify(envelope) {
    const { signature, delivery, ...payload } = envelope || {};
    if (!signature) return false;
    const expected = crypto.createHmac('sha256', this.secret).update(canonical(payload)).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  }
}

module.exports = { DeviceSimulator, PROFILES };
