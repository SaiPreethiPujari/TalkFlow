import { getPubClient } from './redis.js';

/**
 * Redis-backed presence tracker.
 *
 * WHY Redis instead of MongoDB:
 *  - MongoDB writes on every connect/disconnect are slow and don't scale.
 *  - Redis keys with TTL automatically expire if the server crashes,
 *    so you never get stale "online" status stuck in the database.
 *  - Presence checks become O(1) key lookups instead of DB queries.
 *  - Works correctly across multiple server instances out of the box.
 *
 * Key scheme:  presence:{userId}  →  "1"  (EX 90 seconds)
 * Refreshed:   on every socket heartbeat via markActive()
 * Removed:     on clean disconnect via setOffline()
 */

const TTL_SECONDS = 90; // auto-expire if no activity / server crash
const memoryPresence = new Map(); // fallback when Redis is absent: userId -> expiresAt (ms)

function key(userId) {
  return `presence:${userId}`;
}

function isMemoryOnline(userId) {
  const exp = memoryPresence.get(String(userId));
  if (!exp) return false;
  if (Date.now() > exp) {
    memoryPresence.delete(String(userId));
    return false;
  }
  return true;
}

/**
 * Mark a user as online. Sets a Redis key with a TTL, or tracks in memory if Redis is absent.
 */
export async function setOnline(userId) {
  const client = getPubClient();
  if (client) {
    try {
      await client.set(key(userId), '1', 'EX', TTL_SECONDS);
    } catch (err) {
      console.error('[Presence] setOnline error:', err.message);
    }
  } else {
    memoryPresence.set(String(userId), Date.now() + TTL_SECONDS * 1000);
  }
}

/**
 * Mark a user as offline by deleting their presence key.
 */
export async function setOffline(userId) {
  const client = getPubClient();
  if (client) {
    try {
      await client.del(key(userId));
    } catch (err) {
      console.error('[Presence] setOffline error:', err.message);
    }
  } else {
    memoryPresence.delete(String(userId));
  }
}

/**
 * Refresh the TTL for an active user (call on any socket activity).
 * Prevents expiry for users who are idle but still connected.
 */
export async function markActive(userId) {
  const client = getPubClient();
  if (client) {
    try {
      await client.expire(key(userId), TTL_SECONDS);
    } catch (err) {
      // non-fatal — TTL refresh failure just means slightly earlier expiry
    }
  } else if (memoryPresence.has(String(userId))) {
    memoryPresence.set(String(userId), Date.now() + TTL_SECONDS * 1000);
  }
}

/**
 * Check if a single user is online.
 * Falls back to in-memory state when Redis is not configured.
 *
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
export async function isOnline(userId) {
  const client = getPubClient();
  if (!client) return isMemoryOnline(userId);
  try {
    const result = await client.exists(key(userId));
    return result === 1;
  } catch (err) {
    console.error('[Presence] isOnline error:', err.message);
    return isMemoryOnline(userId);
  }
}

/**
 * Bulk-check online status for many users in a single Redis pipeline round-trip.
 * Falls back to in-memory state when Redis is not configured.
 *
 * @param {string[]} userIds
 * @returns {Promise<Record<string, boolean>>} map of userId → online
 */
export async function getManyOnline(userIds) {
  if (!userIds?.length) return {};

  const client = getPubClient();
  if (!client) {
    return Object.fromEntries(userIds.map((id) => [String(id), isMemoryOnline(id)]));
  }

  try {
    const pipeline = client.pipeline();
    for (const id of userIds) {
      pipeline.exists(key(String(id)));
    }
    const results = await pipeline.exec(); // [[err, 0|1], ...]

    return Object.fromEntries(
      userIds.map((id, i) => [String(id), results[i]?.[1] === 1])
    );
  } catch (err) {
    console.error('[Presence] getManyOnline error:', err.message);
    return Object.fromEntries(userIds.map((id) => [String(id), isMemoryOnline(id)]));
  }
}

