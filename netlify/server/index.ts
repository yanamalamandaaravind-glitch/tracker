import express from "express";
import { createServer } from "node:http";
import crypto from "node:crypto";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { Server } from "socket.io";
import { and, desc, eq, lte } from "drizzle-orm";
import { onShutdown } from "@netlify/server";
import { db } from "../../db/index.ts";
import { sessions, locations } from "../../db/schema.ts";

const TTL_HOURS = Math.min(Math.max(Number(process.env.SESSION_TTL_HOURS || 24), 1), 168);

const hash = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const randomToken = () => crypto.randomBytes(32).toString("base64url");
const validId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value);
const validCoords = (p: any) =>
  p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.lat >= -90 && p.lat <= 90 && p.lng >= -180 && p.lng <= 180;

async function getSession(id: unknown) {
  if (!validId(id)) return null;
  const [s] = await db.select().from(sessions).where(eq(sessions.id, id)).limit(1);
  if (!s || s.expiresAt.getTime() <= Date.now()) return null;
  return s;
}

async function ownerSession(id: unknown, token: unknown) {
  const s = await getSession(id);
  if (!s || typeof token !== "string" || token.length < 30 || hash(token) !== s.ownerHash) return null;
  return s;
}

// Expired sessions (and, via cascade, their location history) are removed whenever a new session is created.
async function cleanupExpired() {
  await db.delete(sessions).where(lte(sessions.expiresAt, new Date()));
}

const app = express();
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: "10kb" }));
app.use("/api/", rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false }));

app.get("/api/health", (_req, res) => res.json({ ok: true, storage: "netlify-database" }));

app.post("/api/sessions", async (_req, res) => {
  try {
    await cleanupExpired().catch(err => console.error("Expiry cleanup failed:", err));
    const id = crypto.randomUUID();
    const ownerToken = randomToken();
    const expires = new Date(Date.now() + TTL_HOURS * 60 * 60 * 1000);
    await db.insert(sessions).values({ id, ownerHash: hash(ownerToken), expiresAt: expires });
    res.status(201).json({
      id,
      ownerToken,
      ownerUrl: `/owner.html?id=${id}&key=${ownerToken}`,
      shareUrl: `/share.html?id=${id}`,
      expiresInHours: TTL_HOURS,
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not create a session." });
  }
});

app.get("/api/sessions/:id", async (req, res) => {
  try {
    const s = await ownerSession(req.params.id, req.get("x-owner-token"));
    if (!s) return res.status(403).json({ error: "Invalid owner link." });
    res.json({ sharing: s.sharing, stoppedAt: s.stoppedAt, expiresAt: s.expiresAt });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load session." });
  }
});

app.get("/api/sessions/:id/history", async (req, res) => {
  try {
    const s = await ownerSession(req.params.id, req.get("x-owner-token"));
    if (!s) return res.status(403).json({ error: "Invalid owner link." });
    const points = await db
      .select({ lat: locations.lat, lng: locations.lng, accuracy: locations.accuracy, recorded_at: locations.recordedAt })
      .from(locations)
      .where(eq(locations.sessionId, s.id))
      .orderBy(desc(locations.recordedAt), desc(locations.id))
      .limit(500);
    res.json({ points });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: "Could not load history." });
  }
});

app.use("/api/", (_req, res) => res.status(404).json({ error: "Not found." }));

const server = createServer(app);
const io = new Server(server, { cors: { origin: false }, pingInterval: 25000, pingTimeout: 20000 });

io.use(async (socket, next) => {
  try {
    const { role, sessionId, ownerToken } = (socket.handshake.auth || {}) as Record<string, unknown>;
    const session = await getSession(sessionId);
    if (!session) return next(new Error("This sharing link is invalid or expired."));
    if (role === "owner") {
      if (typeof ownerToken !== "string" || hash(ownerToken) !== session.ownerHash) return next(new Error("Invalid owner credentials."));
    } else if (role !== "sharer") return next(new Error("Invalid connection role."));
    socket.data.sessionId = session.id;
    socket.data.role = role;
    next();
  } catch (e) {
    console.error(e);
    next(new Error("Could not connect. Please try again."));
  }
});

io.on("connection", socket => {
  const id: string = socket.data.sessionId;
  socket.join(id);
  if (socket.data.role !== "sharer") return;

  const safe = (fn: (...args: any[]) => Promise<void>) => (...args: any[]) => fn(...args).catch(err => console.error(err));

  socket.on("sharing:started", safe(async () => {
    const s = await getSession(id);
    if (!s) return;
    await db.update(sessions).set({ sharing: true, stoppedAt: null }).where(eq(sessions.id, id));
    io.to(id).emit("sharing:status", { sharing: true });
  }));

  socket.on("location:update", safe(async point => {
    if (!validCoords(point)) return;
    const s = await getSession(id);
    if (!s || !s.sharing) return;
    const accuracy = Number.isFinite(point.accuracy) ? Math.max(0, Math.min(point.accuracy, 10000)) : null;
    const [row] = await db
      .insert(locations)
      .values({ sessionId: id, lat: point.lat, lng: point.lng, accuracy })
      .returning({ recordedAt: locations.recordedAt });
    io.to(id).emit("location:updated", { lat: point.lat, lng: point.lng, accuracy, recordedAt: row.recordedAt });
  }));

  const stopSharing = safe(async () => {
    const updated = await db
      .update(sessions)
      .set({ sharing: false, stoppedAt: new Date() })
      .where(and(eq(sessions.id, id), eq(sessions.sharing, true)))
      .returning({ id: sessions.id });
    if (updated.length) io.to(id).emit("sharing:status", { sharing: false });
  });
  socket.on("sharing:stopped", stopSharing);
  socket.on("disconnect", stopSharing);
});

onShutdown(async ({ drained }) => {
  // Socket.IO clients reconnect automatically to the replacement instance.
  io.disconnectSockets(true);
  await drained;
});

// Netlify Server routes requests (including WebSocket upgrades) to this http.Server; do not call listen().
export default server;
