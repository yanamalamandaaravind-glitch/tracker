require('dotenv').config();
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs/promises');
const crypto = require('crypto');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false }, pingInterval: 25000, pingTimeout: 20000 });
const PORT = process.env.PORT || 3000;
const TTL_HOURS = Math.min(Math.max(Number(process.env.SESSION_TTL_HOURS || 24), 1), 168);
const DATA_DIR = path.join(__dirname, 'data');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
const LOCATIONS_FILE = path.join(DATA_DIR, 'locations.json');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const randomToken = () => crypto.randomBytes(32).toString('base64url');
const validId = value => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
const validCoords = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.lat >= -90 && p.lat <= 90 && p.lng >= -180 && p.lng <= 180;
let sessions = {};
let locations = {};
let writeQueue = Promise.resolve();

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (err) { if (err.code === 'ENOENT') return fallback; throw err; }
}
function saveJson(file, value) {
  // Serialize writes so simultaneous socket events cannot overwrite each other's updates.
  writeQueue = writeQueue.then(async () => {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(value, null, 2), 'utf8');
    await fs.rename(temp, file);
  });
  return writeQueue;
}
async function saveSessions() { return saveJson(SESSIONS_FILE, sessions); }
async function saveLocations() { return saveJson(LOCATIONS_FILE, locations); }
async function getSession(id) {
  if (!validId(id)) return null;
  const s = sessions[id];
  if (!s || Date.parse(s.expires_at) <= Date.now()) return null;
  return s;
}
async function ownerAuthorized(id, token) {
  const s = await getSession(id);
  return !!(s && typeof token === 'string' && token.length >= 30 && hash(token) === s.owner_hash);
}

app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: '10kb' }));
app.use('/api/', rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => res.json({ ok: true, storage: 'local-json-files' }));

app.post('/api/sessions', async (_req, res) => {
  try {
    const id = crypto.randomUUID();
    const ownerToken = randomToken();
    const created = new Date();
    const expires = new Date(created.getTime() + TTL_HOURS * 60 * 60 * 1000);
    sessions[id] = { id, owner_hash: hash(ownerToken), created_at: created.toISOString(), expires_at: expires.toISOString(), sharing: false, stopped_at: null };
    locations[id] = [];
    await Promise.all([saveSessions(), saveLocations()]);
    res.status(201).json({ id, ownerToken, ownerUrl: `/owner.html?id=${id}&key=${ownerToken}`, shareUrl: `/share.html?id=${id}`, expiresInHours: TTL_HOURS });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not create a session. Check that the app can write to its data folder.' }); }
});

app.get('/api/sessions/:id', async (req, res) => {
  try {
    if (!await ownerAuthorized(req.params.id, req.get('x-owner-token'))) return res.status(403).json({ error: 'Invalid owner link.' });
    const s = await getSession(req.params.id);
    res.json({ sharing: s.sharing, stoppedAt: s.stopped_at, expiresAt: s.expires_at });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not load session.' }); }
});

app.get('/api/sessions/:id/history', async (req, res) => {
  try {
    if (!await ownerAuthorized(req.params.id, req.get('x-owner-token'))) return res.status(403).json({ error: 'Invalid owner link.' });
    const points = (locations[req.params.id] || []).slice(-500).reverse();
    res.json({ points: points.map(p => ({ lat: p.lat, lng: p.lng, accuracy: p.accuracy, recorded_at: p.recorded_at })) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not load history.' }); }
});

io.use(async (socket, next) => {
  const { role, sessionId, ownerToken } = socket.handshake.auth || {};
  const session = await getSession(sessionId);
  if (!session) return next(new Error('This sharing link is invalid or expired.'));
  if (role === 'owner') {
    if (!ownerToken || hash(ownerToken) !== session.owner_hash) return next(new Error('Invalid owner credentials.'));
  } else if (role !== 'sharer') return next(new Error('Invalid connection role.'));
  socket.sessionId = sessionId;
  socket.role = role;
  next();
});

io.on('connection', socket => {
  const id = socket.sessionId;
  socket.join(id);
  if (socket.role !== 'sharer') return;

  socket.on('sharing:started', async () => {
    const s = await getSession(id);
    if (!s) return;
    s.sharing = true;
    s.stopped_at = null;
    await saveSessions();
    io.to(id).emit('sharing:status', { sharing: true });
  });

  socket.on('location:update', async point => {
    if (!validCoords(point)) return;
    const s = await getSession(id);
    if (!s || !s.sharing) return;
    const accuracy = Number.isFinite(point.accuracy) ? Math.max(0, Math.min(point.accuracy, 10000)) : null;
    const recordedAt = new Date().toISOString();
    const list = locations[id] || (locations[id] = []);
    list.push({ lat: point.lat, lng: point.lng, accuracy, recorded_at: recordedAt });
    if (list.length > 5000) list.splice(0, list.length - 5000);
    await saveLocations();
    io.to(id).emit('location:updated', { lat: point.lat, lng: point.lng, accuracy, recordedAt });
  });

  const stopSharing = async () => {
    const s = sessions[id];
    if (!s || !s.sharing) return;
    s.sharing = false;
    s.stopped_at = new Date().toISOString();
    await saveSessions();
    io.to(id).emit('sharing:status', { sharing: false });
  };
  socket.on('sharing:stopped', stopSharing);
  socket.on('disconnect', stopSharing);
});

app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

async function start() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  sessions = await readJson(SESSIONS_FILE, {});
  locations = await readJson(LOCATIONS_FILE, {});
  // Expired sessions and their location history are removed at startup and hourly.
  const cleanup = async () => {
    const now = Date.now();
    let changed = false;
    for (const [id, s] of Object.entries(sessions)) {
      if (Date.parse(s.expires_at) <= now) {
        delete sessions[id]; delete locations[id]; changed = true;
      }
    }
    if (changed) await Promise.all([saveSessions(), saveLocations()]);
  };
  await cleanup();
  setInterval(() => cleanup().catch(err => console.error('Expiry cleanup failed:', err)), 60 *  60 * 1000).unref();
  server.listen(PORT, () => console.log(`Location sharing app listening on ${PORT}`));
}
start().catch(err => { console.error('Could not start app:', err); process.exit(1); });

process.on('SIGTERM', () => server.close(() => process.exit(0)));
