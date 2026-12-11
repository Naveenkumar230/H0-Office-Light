require('dotenv').config();
const http = require('http');
const path = require('path');
const fs = require('fs');
const express = require('express');
const mqtt = require('mqtt');
const { WebSocketServer } = require('ws');

const {
  MQTT_URL, MQTT_USERNAME, MQTT_PASSWORD, PORT = 3000, DASHBOARD_PASSWORD,
  MONGODB_URI,                                  // add later, e.g. mongodb+srv://...
} = process.env;
const DATA_DIR = process.env.DATA_DIR || __dirname;
const SCHEDULE_TZ = process.env.SCHEDULE_TZ || 'Asia/Kolkata';

if (!MQTT_URL) console.log('[DEMO] MQTT_URL not set: running with simulated devices');
const offlineStub = { connected: false, on() {}, subscribe() {}, publish() {} };

// floor slug -> number of devices (each device = 3 relay channels)
const FLOORS = { ground_floor: 2, first_floor: 6, second_floor: 14, third_floor: 13, fourth_floor: 1 };
const STALE_MS = 20000; // telemetry arrives every 5 s
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// ── Storage: MongoDB when MONGODB_URI is set, JSON files otherwise ──
let Setting = null;
async function initStorage() {
  if (!MONGODB_URI) {
    console.log(`[DB] MONGODB_URI not set: saving names and schedules to JSON files in ${DATA_DIR}`);
    return;
  }
  try {
    const mongoose = require('mongoose');
    await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 8000 });
    Setting = mongoose.model('Setting', new mongoose.Schema(
      { _id: String, value: mongoose.Schema.Types.Mixed },
      { minimize: false, versionKey: false },
    ));
    console.log('[DB] MongoDB connected');
  } catch (e) {
    console.error('[DB] MongoDB unavailable, falling back to JSON files:', e.message);
    Setting = null;
  }
}
const fileOf = (key) => path.join(DATA_DIR, `${key}.json`);

async function dbSave(key, value) {
  if (Setting) {
    await Setting.findByIdAndUpdate(key, { $set: { value } }, { upsert: true });
  } else {
    await fs.promises.writeFile(fileOf(key), JSON.stringify(value, null, 2));
  }
}
async function dbLoad(key, fallback) {
  if (Setting) {
    try {
      const doc = await Setting.findById(key).lean();
      if (doc && doc.value && typeof doc.value === 'object') return doc.value;
    } catch (e) { console.error(`[DB] load ${key} failed:`, e.message); return fallback; }
  }
  try {
    const v = JSON.parse(fs.readFileSync(fileOf(key), 'utf8'));
    if (Setting) dbSave(key, v).catch(() => {});      // migrate an old JSON file into MongoDB
    return v;
  } catch { return fallback; }
}

// ── Light names (room names), shared by every browser ───────
let names = {};
function sanitizeNames(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    const m = /^([a-z_]+)\/(\d+)$/.exec(k);
    if (!m || !has(FLOORS, m[1]) || +m[2] < 1 || +m[2] > FLOORS[m[1]]) continue;
    const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 28);
    if (s) out[k] = s;
  }
  return out;
}

// ── Schedules (building + each floor) ───────────────────────
const defSched = () => ({
  enabled: false, on: '09:00', off: '18:00',
  lunch: { enabled: true, start: '13:00', end: '14:00' }, days: [1, 2, 3, 4, 5, 6],
});
let schedules = {};
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

// ── Optional password gate (HTTP + WebSocket) ───────────────
const authOk = (req) => {
  if (!DASHBOARD_PASSWORD) return true;
  const raw = Buffer.from((req.headers.authorization || '').split(' ')[1] || '', 'base64').toString();
  return raw.slice(raw.indexOf(':') + 1) === DASHBOARD_PASSWORD;
};

const app = express();
app.use(express.json());
app.use((req, res, next) =>
  authOk(req) ? next() : res.set('WWW-Authenticate', 'Basic realm="AIPL High Bay"').status(401).send('Password required'));
app.use(express.static(path.join(__dirname, 'public')));

// ── Device state ────────────────────────────────────────────
const devices = new Map();
const getDevice = (floor, light) => {
  const k = `${floor}/${light}`;
  if (!devices.has(k)) {
    devices.set(k, {
      floor, light, online: false, rssi: null, fw: null, ip: null, ts: 0,
      channels: [0, 1, 2].map(() => ({ state: null, kwh: 0, on: 0 })),
    });
  }
  return devices.get(k);
};

// ── WebSocket ───────────────────────────────────────────────
const server = http.createServer(app);
const wss = new WebSocketServer({ server, verifyClient: ({ req }) => authOk(req) });
const broadcast = (msg) => {
  const data = JSON.stringify(msg);
  wss.clients.forEach((c) => c.readyState === 1 && c.send(data));
};
wss.on('connection', (ws) =>
  ws.send(JSON.stringify({ type: 'snapshot', mqtt: client.connected, devices: [...devices.values()], schedules, names })));

// ── MQTT ────────────────────────────────────────────────────
const client = !MQTT_URL ? offlineStub : mqtt.connect(MQTT_URL, {
  username: MQTT_USERNAME, password: MQTT_PASSWORD,
  clientId: `aipl-dashboard-${Math.random().toString(16).slice(2, 8)}`,
  reconnectPeriod: 3000, clean: true,
});

client.on('connect', () => {
  console.log('[MQTT] connected');
  client.subscribe(['aipl/+/+/telemetry', 'aipl/+/+/status', 'aipl/+/+/+/state'], { qos: 1 });
  broadcast({ type: 'broker', mqtt: true });
});
client.on('close', () => broadcast({ type: 'broker', mqtt: false }));
client.on('error', (e) => console.error('[MQTT]', e.message));

client.on('message', (topic, buf) => {
  const p = topic.split('/');               // aipl/<floor>/light<N>/...
  const floor = p[1];
  const light = parseInt((p[2] || '').replace('light', ''), 10);
  if (!has(FLOORS, floor) || !light || light > FLOORS[floor]) return;

  const d = getDevice(floor, light);
  const msg = buf.toString();
  d.sim = false;

  if (p[3] === 'telemetry' && p.length === 4) {
    try {
      const j = JSON.parse(msg);
      (j.channels || []).slice(0, 3).forEach((c, i) => {
        d.channels[i] = { state: !!c.state, kwh: c.kwh_used || 0, on: c.on_seconds || 0 };
      });
      Object.assign(d, { rssi: j.rssi, fw: j.firmware, ip: j.ip || d.ip, online: true, ts: Date.now() });
    } catch { return; }
  } else if (p[3] === 'status' && p.length === 4) {
    d.online = msg === 'online';
    if (d.online) d.ts = Date.now();
  } else if (/^relay[1-3]$/.test(p[3] || '') && p[4] === 'state') {
    d.channels[parseInt(p[3].slice(5), 10) - 1].state = msg === 'ON';
  } else return;

  broadcast({ type: 'device', device: d });
});

// Mark devices offline when telemetry stops (power or WiFi loss)
setInterval(() => {
  devices.forEach((d) => {
    if (!d.sim && d.online && d.ts && Date.now() - d.ts > STALE_MS) {
      d.online = false;
      broadcast({ type: 'device', device: d });
    }
  });
}, 5000);

// ── Command API ─────────────────────────────────────────────
// body: { scope: 'all'|'floor'|'device'|'relay', floor, light, relay, state: true|false }
app.post('/api/command', (req, res) => {
  const { scope, floor, light, relay, state } = req.body || {};
  if (typeof state !== 'boolean') return res.status(400).json({ error: 'state must be boolean' });

  let topic;
  if (scope === 'all') topic = 'aipl/all/command';
  else if (typeof floor !== 'string' || !has(FLOORS, floor)) return res.status(400).json({ error: 'unknown floor' });
  else if (scope === 'floor') topic = `aipl/${floor}/command`;
  else if (!Number.isInteger(light) || light < 1 || light > FLOORS[floor]) return res.status(400).json({ error: 'bad light' });
  else if (scope === 'device') topic = `aipl/${floor}/light${light}/command`;
  else if (scope === 'relay' && [1, 2, 3].includes(relay)) topic = `aipl/${floor}/light${light}/relay${relay}/command`;
  else return res.status(400).json({ error: 'bad scope' });

  publishCmd(topic, state ? 'ON' : 'OFF');
  res.json({ ok: true, topic, demo: !client.connected });
});

// ── Names API ───────────────────────────────────────────────
// body: { names: { "second_floor/5": "Packing Hall", ... } }   (empty object = reset all)
app.get('/api/names', (_req, res) => res.json({ names }));
app.put('/api/names', async (req, res) => {
  const clean = sanitizeNames((req.body || {}).names);
  if (!clean) return res.status(400).json({ error: 'names must be an object' });
  try {
    await dbSave('lightNames', clean);
    names = clean;
    broadcast({ type: 'names', names });
    res.json({ names });
  } catch (e) {
    console.error('[DB] save names failed:', e.message);
    res.status(500).json({ error: 'Could not save names' });
  }
});

// ── Demo mode: simulated devices when the broker is offline ─────
Object.entries(FLOORS).forEach(([floor, n]) => {
  for (let l = 1; l <= n; l++) {
    const d = getDevice(floor, l);
    Object.assign(d, { sim: true, online: true, fw: 'demo', ts: Date.now(), rssi: -45 - Math.floor(Math.random() * 30) });
    d.channels.forEach((c) => { c.state = true; });
  }
});

// When a real broker connects, simulated devices step aside until real telemetry arrives
client.on('connect', () => {
  devices.forEach((d) => {
    if (!d.sim) return;
    d.sim = false; d.online = false;
    d.channels.forEach((c) => { c.state = null; });
    broadcast({ type: 'device', device: d });
  });
});

function publishCmd(topic, payload) {
  if (client.connected) return client.publish(topic, payload, { qos: 1 });
  simulate(topic, payload === 'ON');
}

// topic: aipl/all/command | aipl/<floor>/command | aipl/<floor>/light<N>/command | .../relay<R>/command
function simulate(topic, on) {
  const [, scope, a, b] = topic.split('/');
  devices.forEach((d) => {
    if (!d.sim) return;
    let ch = null;
    if (scope === 'all' || (scope === d.floor && a === 'command')) ch = [0, 1, 2];
    else if (scope === d.floor && a === `light${d.light}`)
      ch = b === 'command' ? [0, 1, 2] : /^relay[1-3]$/.test(b || '') ? [+b.slice(5) - 1] : null;
    if (!ch) return;
    ch.forEach((i) => { d.channels[i].state = on; });
    broadcast({ type: 'device', device: d });
  });
}

// ── Schedules API ───────────────────────────────────────────
app.get('/api/schedules', (_req, res) => res.json(schedules));
app.put('/api/schedules/:scope', async (req, res) => {
  const k = req.params.scope;
  const s = req.body || {};
  if (!has(schedules, k)) return res.status(404).json({ error: 'Unknown schedule' });
  const l = s.lunch || {};
  if (![s.on, s.off, l.start, l.end].every((t) => TIME.test(t || '')) || !Array.isArray(s.days))
    return res.status(400).json({ error: 'Enter a valid time for every field' });
  const next = {
    enabled: !!s.enabled, on: s.on, off: s.off,
    lunch: { enabled: !!l.enabled, start: l.start, end: l.end },
    days: [...new Set(s.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))],
  };
  try {
    await dbSave('schedules', { ...schedules, [k]: next });
  } catch (e) {
    console.error('[DB] save schedules failed:', e.message);
    return res.status(500).json({ error: 'Could not save schedule' });
  }
  schedules[k] = next;
  broadcast({ type: 'schedules', schedules });
  res.json(next);
});

// ── Schedule runner ─────────────────────────────────────────
// Check every 15 s; each event fires once per minute, in SCHEDULE_TZ (default Asia/Kolkata).
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const tzFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: SCHEDULE_TZ, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function localNow() {
  const p = Object.fromEntries(tzFmt.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { hm: `${p.hour}:${p.minute}`, day: WD[p.weekday], date: `${p.year}-${p.month}-${p.day}` };
}

const fired = new Set();
setInterval(() => {
  const { hm, day, date } = localNow();
  const stamp = `${date} ${hm}`;
  Object.entries(schedules).forEach(([k, s]) => {
    if (!s.enabled || !s.days.includes(day) || fired.has(k + stamp)) return;
    let ev = null;
    if (hm === s.on) ev = 'ON';
    else if (hm === s.off) ev = 'OFF';
    else if (s.lunch.enabled && hm === s.lunch.start) ev = 'OFF';
    else if (s.lunch.enabled && hm === s.lunch.end) ev = 'ON';
    if (!ev) return;
    fired.add(k + stamp);
    if (fired.size > 500) fired.clear();
    console.log(`[SCHEDULE] ${k} -> ${ev} at ${hm} (${SCHEDULE_TZ})`);
    if (k !== 'all') return publishCmd(`aipl/${k}/command`, ev);
    // Building schedule: skip floors that have their own different time
    const own = Object.keys(FLOORS).filter((f) => schedules[f].enabled);
    if (!own.length) return publishCmd('aipl/all/command', ev);
    Object.keys(FLOORS).filter((f) => !own.includes(f)).forEach((f) => publishCmd(`aipl/${f}/command`, ev));
  });
}, 15000);

// ── Start ───────────────────────────────────────────────────
(async () => {
  await initStorage();
  const saved = await dbLoad('schedules', {});
  ['all', ...Object.keys(FLOORS)].forEach((k) => { schedules[k] = { ...defSched(), ...saved[k] }; });
  names = sanitizeNames(await dbLoad('lightNames', {})) || {};
  console.log(`[DB] loaded ${Object.keys(names).length} light names`);
  server.listen(PORT, () => console.log(`[HTTP] Dashboard on http://localhost:${PORT}`));
})();