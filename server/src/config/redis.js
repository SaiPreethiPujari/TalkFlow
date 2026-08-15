import Redis from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';

let pubClient = null;
let subClient = null;

/**
 * Creates and returns Redis pub/sub clients + the Socket.IO adapter.
 * If REDIS_URL is unset, returns null and the app runs single-instance.
 *
 * @returns {{ pubClient: Redis, subClient: Redis, adapter: any } | null}
 */
export function createRedisClients() {
  const url = process.env.REDIS_URL;
  if (!url) {
    console.log('REDIS_URL not set — running in single-instance mode (no Redis)');
    return null;
  }

  const sharedOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    retryStrategy(times) {
      // Exponential back-off capped at 10 s
      const delay = Math.min(times * 200, 10_000);
      console.warn(`[Redis] Reconnect attempt #${times}, waiting ${delay}ms`);
      return delay;
    },
  };

  pubClient = new Redis(url, sharedOptions);
  subClient = pubClient.duplicate();

  pubClient.on('connect', () => console.log('[Redis] pub client connected'));
  pubClient.on('ready',   () => console.log('[Redis] pub client ready'));
  pubClient.on('error',   (err) => console.error('[Redis] pub error:', err.message));
  pubClient.on('close',   () => console.warn('[Redis] pub connection closed'));

  subClient.on('connect', () => console.log('[Redis] sub client connected'));
  subClient.on('ready',   () => console.log('[Redis] sub client ready'));
  subClient.on('error',   (err) => console.error('[Redis] sub error:', err.message));
  subClient.on('close',   () => console.warn('[Redis] sub connection closed'));

  return {
    pubClient,
    subClient,
    adapter: createAdapter(pubClient, subClient),
  };
}

/**
 * Returns the shared pub client (for publishing custom app-level events).
 * Returns null when Redis is not configured.
 */
export function getPubClient() {
  return pubClient;
}

/**
 * Returns the shared sub client (for subscribing to custom app-level channels).
 * Returns null when Redis is not configured.
 */
export function getSubClient() {
  return subClient;
}

/**
 * Publish a JSON payload to a Redis channel.
 * Silently no-ops when Redis is not configured.
 *
 * @param {string} channel - Redis channel name
 * @param {object} payload - Data to publish (will be JSON-serialised)
 */
export async function publish(channel, payload) {
  if (!pubClient) return;
  try {
    await pubClient.publish(channel, JSON.stringify(payload));
  } catch (err) {
    console.error(`[Redis] publish error on channel "${channel}":`, err.message);
  }
}

/**
 * Subscribe to a Redis channel and invoke a handler for every message.
 * Silently no-ops when Redis is not configured.
 *
 * @param {string}   channel - Redis channel name
 * @param {Function} handler - Called with the parsed JSON payload
 */
export function subscribe(channel, handler) {
  if (!subClient) return;
  // Use a dedicated duplicate so we don't pollute the shared sub client's
  // subscription list — keeps things clean when subscribing from multiple places.
  const listener = subClient.duplicate();

  listener.on('error', (err) =>
    console.error(`[Redis] subscriber error on channel "${channel}":`, err.message)
  );

  listener.subscribe(channel, (err) => {
    if (err) console.error(`[Redis] failed to subscribe to "${channel}":`, err.message);
    else console.log(`[Redis] subscribed to channel: ${channel}`);
  });

  listener.on('message', (_ch, message) => {
    try {
      handler(JSON.parse(message));
    } catch (err) {
      console.error(`[Redis] failed to parse message on "${channel}":`, err.message);
    }
  });

  // Return an unsubscribe function for clean teardown
  return () => listener.disconnect();
}

/**
 * Gracefully close both Redis connections.
 * Call during SIGTERM/SIGINT handling.
 */
export async function closeRedisClients() {
  const tasks = [];
  if (pubClient) tasks.push(pubClient.quit().catch(() => pubClient.disconnect()));
  if (subClient) tasks.push(subClient.quit().catch(() => subClient.disconnect()));
  await Promise.allSettled(tasks);
  pubClient = null;
  subClient = null;
  console.log('[Redis] connections closed');
}
