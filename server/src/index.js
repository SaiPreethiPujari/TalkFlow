import 'dotenv/config';
import mongoose from 'mongoose';
import express from 'express';
import http from 'http';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { Server } from 'socket.io';
import { connectDB } from './config/db.js';
import { createRedisClients, closeRedisClients, subscribe } from './config/redis.js';
import authRoutes from './routes/authRoutes.js';
import chatRoutes from './routes/chatRoutes.js';
import callRoutes from './routes/callRoutes.js';
import { registerSocketHandlers } from './sockets/index.js';

// ── Resilience: MUST be registered FIRST, before any async DB operations ──────
// On Windows + Node v22 + OpenSSL 3, MongoDB Atlas drops TLS sessions and the
// driver surfaces the error as an uncaughtException that kills the process.
// Mongoose auto-reconnects — we just need to prevent the crash.
function isMongoTransientError(err) {
  const name = err?.name ?? '';
  const msg  = err?.message ?? '';
  return (
    name === 'MongoPoolClearedError'       ||
    name === 'MongoNetworkError'           ||
    name === 'MongoServerError'            ||
    msg.includes('SSL')                    ||
    msg.includes('TLS')                    ||
    msg.includes('ECONNRESET')             ||
    msg.includes('pool was cleared')       ||
    msg.includes('tlsv1 alert')            ||
    msg.includes('alert internal error')   ||
    msg.includes('ERR_SSL_TLSV1_ALERT')
  );
}

process.on('uncaughtException', (err) => {
  if (isMongoTransientError(err)) {
    console.warn('[MongoDB] TLS blip — Mongoose will reconnect automatically:', err.message);
    return; // do NOT exit
  }
  console.error('[Server] Fatal uncaught exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  if (isMongoTransientError(reason)) {
    console.warn('[MongoDB] Network error — auto-reconnecting:', reason?.message);
    return;
  }
  console.error('[Server] Unhandled rejection:', reason);
});

// ── ─────────────────────────────────────────────────────────────────────────

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 4000;

// ── Validation ──────────────────────────────────────────────────────────────
if (!process.env.MONGODB_URI) {
  console.error('Missing MONGODB_URI');
  process.exit(1);
}
if (!process.env.JWT_SECRET) {
  console.error('Missing JWT_SECRET');
  process.exit(1);
}

// ── App & HTTP server ────────────────────────────────────────────────────────
const app = express();
const server = http.createServer(app);

const corsOriginChecker = (origin, callback) => {
  // Allow requests with no origin (like mobile apps, curl, server-to-server)
  if (!origin) return callback(null, true);
  
  // Allow any localhost / 127.0.0.1 port
  const isLocalhost = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  const isConfiguredClient = process.env.CLIENT_URL && origin === process.env.CLIENT_URL;

  if (isLocalhost || isConfiguredClient) {
    return callback(null, true);
  }
  callback(new Error(`CORS blocked for origin: ${origin}`));
};

// ── Socket.IO ────────────────────────────────────────────────────────────────
const io = new Server(server, {
  cors: { origin: corsOriginChecker, credentials: true },
});

// ── Redis (optional) ─────────────────────────────────────────────────────────
const redis = createRedisClients();
if (redis?.adapter) {
  io.adapter(redis.adapter);
  console.log('[Server] Socket.IO using Redis pub/sub adapter');

  // Subscribe to the presence channel.
  // Any server instance or external worker can now react to
  // real-time presence events published by the socket handler.
  subscribe('presence', ({ userId, online, lastSeen }) => {
    // Example: future push-notification worker would listen here.
    // For now we just log — the socket side already handles the emit.
    console.log(`[Presence] user ${userId} is now ${online ? 'online' : 'offline'} (${lastSeen})`);
  });
}

// ── Register socket handlers ─────────────────────────────────────────────────
app.set('io', io);
registerSocketHandlers(io);

// ── Express middleware ───────────────────────────────────────────────────────
app.use(cors({ origin: corsOriginChecker, credentials: true }));
app.use(express.json({ limit: '2mb' }));

const uploadsPath = path.join(__dirname, '../uploads');
app.use('/uploads', express.static(uploadsPath));

// ── Routes ───────────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);
app.use('/api/chats', chatRoutes);
app.use('/api/calls', callRoutes);

// ── Global error handler ─────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  if (err.code === 'LIMIT_FILE_SIZE') {
    return res
      .status(400)
      .json({ error: 'File is too large. Maximum size is 5 MB for avatars and 15 MB for attachments.' });
  }
  console.error(err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

// ── Database (with TLS-resilient retry) ──────────────────────────────────────
// On Windows + Node v22, Atlas occasionally sends a TLS alert on the FIRST
// connection attempt. We retry up to 10 times so the server always comes up.
const MAX_DB_RETRIES = 10;
for (let attempt = 1; attempt <= MAX_DB_RETRIES; attempt++) {
  try {
    await connectDB(process.env.MONGODB_URI);
    break; // connected — move on
  } catch (err) {
    if (isMongoTransientError(err) && attempt < MAX_DB_RETRIES) {
      const waitMs = attempt * 2000; // 2 s, 4 s, 6 s … 18 s
      console.warn(
        `[MongoDB] Attempt ${attempt}/${MAX_DB_RETRIES} failed (TLS blip), ` +
        `retrying in ${waitMs / 1000}s…`
      );
      await new Promise((r) => setTimeout(r, waitMs));
    } else {
      console.error('[MongoDB] Could not connect after', attempt, 'attempts:', err.message);
      process.exit(1);
    }
  }
}

// Log Mongoose reconnect lifecycle
mongoose.connection.on('disconnected', () =>
  console.warn('[MongoDB] Connection lost — waiting to reconnect…')
);
mongoose.connection.on('reconnected', () =>
  console.log('[MongoDB] Reconnected successfully')
);

// ── Start ────────────────────────────────────────────────────────────────────
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[Server Error] Port ${PORT} is already in use by another running process.`);
    console.error(`Please stop any other running dev servers or kill the process on port ${PORT}.`);
    process.exit(1);
  }
  console.error('[Server Error]', err);
});

server.listen(PORT, () => {
  console.log(`[Server] Listening on http://localhost:${PORT}`);
});

// ── Graceful shutdown ────────────────────────────────────────────────────────
async function shutdown(signal) {
  console.log(`\n[Server] Received ${signal}, shutting down gracefully…`);
  server.close(async () => {
    await closeRedisClients();
    console.log('[Server] HTTP server closed. Goodbye.');
    process.exit(0);
  });

  // Force-exit after 10 s if shutdown hangs
  setTimeout(() => {
    console.error('[Server] Forced exit after timeout');
    process.exit(1);
  }, 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));
