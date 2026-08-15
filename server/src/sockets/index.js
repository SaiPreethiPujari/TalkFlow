import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import Chat from '../models/Chat.js';
import Message from '../models/Message.js';
import Call from '../models/Call.js';
import { setOnline, setOffline, markActive } from '../config/presence.js';
import { publish } from '../config/redis.js';

// ── Helpers ──────────────────────────────────────────────────────────────────

async function userChats(userId) {
  return Chat.find({ participants: userId }).select('_id participants').lean();
}

function relayToUser(io, toUserId, event, payload) {
  io.to(`user:${toUserId}`).emit(event, payload);
}

/**
 * Broadcast a presence change to all chat partners of this user.
 * Also publishes to the Redis "presence" channel so any other server
 * instance (or future workers) can react.
 */
async function broadcastPresence(io, userId, online, chats) {
  const now = new Date();

  // 1. Notify all chat-room members via Socket.IO (adapter handles cross-instance)
  for (const c of chats) {
    io.to(`chat:${c._id}`).emit('presence', { userId, online, lastSeen: now });
  }

  // 2. Publish to Redis channel for any non-socket subscribers (workers, etc.)
  await publish('presence', { userId, online, lastSeen: now.toISOString() });
}

// ── Socket handler ───────────────────────────────────────────────────────────

export function registerSocketHandlers(io) {
  // ── Auth middleware ──────────────────────────────────────────────────────
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token || socket.handshake.query?.token;
      if (!token) return next(new Error('Unauthorized'));
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      socket.userId = String(payload.sub);
      next();
    } catch {
      next(new Error('Unauthorized'));
    }
  });

  io.on('connection', async (socket) => {
    const userId = socket.userId;
    socket.join(`user:${userId}`);

    // ── Presence: online ────────────────────────────────────────────────
    // Redis: set TTL key (fast, auto-expires on crash)
    // MongoDB: only update lastSeen on DISCONNECT (not on every connect)
    await setOnline(userId);

    const chats = await userChats(userId);
    for (const c of chats) {
      socket.join(`chat:${c._id}`);
    }

    // Broadcast "online" to all chat partners + Redis presence channel
    await broadcastPresence(io, userId, true, chats);

    // ── Heartbeat: refresh TTL on every client ping ─────────────────────
    // Keeps Redis key alive for long-lived idle connections.
    socket.on('heartbeat', () => {
      markActive(userId);
    });

    // ── Chat room management ────────────────────────────────────────────
    socket.on('join_chat', async ({ chatId }, cb) => {
      try {
        const chat = await Chat.findOne({ _id: chatId, participants: userId });
        if (!chat) return cb?.({ error: 'Not allowed' });
        socket.join(`chat:${chatId}`);
        cb?.({ ok: true });
      } catch (e) {
        cb?.({ error: e.message });
      }
    });

    socket.on('leave_chat', ({ chatId }) => {
      socket.leave(`chat:${chatId}`);
    });

    // ── Typing indicators ───────────────────────────────────────────────
    socket.on('typing_start', ({ chatId }) => {
      markActive(userId); // refresh presence TTL on any activity
      socket.to(`chat:${chatId}`).emit('typing', { chatId, userId, typing: true });
    });

    socket.on('typing_stop', ({ chatId }) => {
      socket.to(`chat:${chatId}`).emit('typing', { chatId, userId, typing: false });
    });

    // ── Message delivery & read receipts ────────────────────────────────
    socket.on('message_delivered', async ({ messageId, chatId }) => {
      try {
        markActive(userId);
        const msg = await Message.findOne({ _id: messageId, chat: chatId });
        if (!msg) return;
        if (String(msg.sender) === userId) return;
        if (!msg.status.deliveredTo.some((id) => String(id) === userId)) {
          msg.status.deliveredTo.push(userId);
          await msg.save();
        }
        io.to(`chat:${chatId}`).emit('message_status', {
          messageId,
          chatId,
          deliveredTo: msg.status.deliveredTo,
          readBy: msg.status.readBy,
        });
      } catch (e) {
        console.error('[socket] message_delivered:', e.message);
      }
    });

    socket.on('message_read', async ({ messageId, chatId }) => {
      try {
        markActive(userId);
        const msg = await Message.findOne({ _id: messageId, chat: chatId });
        if (!msg) return;
        if (String(msg.sender) === userId) return;
        if (!msg.status.readBy.some((id) => String(id) === userId)) {
          msg.status.readBy.push(userId);
          if (!msg.status.deliveredTo.some((id) => String(id) === userId)) {
            msg.status.deliveredTo.push(userId);
          }
          await msg.save();
        }
        io.to(`chat:${chatId}`).emit('message_status', {
          messageId,
          chatId,
          deliveredTo: msg.status.deliveredTo,
          readBy: msg.status.readBy,
        });
      } catch (e) {
        console.error('[socket] message_read:', e.message);
      }
    });

    socket.on('mark_chat_read', async ({ chatId }) => {
      try {
        markActive(userId);
        const chat = await Chat.findOne({ _id: chatId, participants: userId });
        if (!chat) return;
        const unread = await Message.find({
          chat: chatId,
          sender: { $ne: userId },
          'status.readBy': { $ne: userId },
        });
        for (const msg of unread) {
          if (!msg.status.readBy.some((id) => String(id) === userId)) {
            msg.status.readBy.push(userId);
          }
          if (!msg.status.deliveredTo.some((id) => String(id) === userId)) {
            msg.status.deliveredTo.push(userId);
          }
          await msg.save();
          io.to(`chat:${chatId}`).emit('message_status', {
            messageId: msg._id,
            chatId,
            deliveredTo: msg.status.deliveredTo,
            readBy: msg.status.readBy,
          });
        }
      } catch (e) {
        console.error('[socket] mark_chat_read:', e.message);
      }
    });

    // ── WebRTC signaling ────────────────────────────────────────────────
    socket.on('call_initiate', async ({ toUserId, chatId, type, callId }, cb) => {
      try {
        if (!toUserId || !callId) return cb?.({ error: 'Invalid payload' });

        const [caller, peer] = await Promise.all([
          User.findById(userId).select('blockedUsers').lean(),
          User.findById(toUserId).select('blockedUsers').lean(),
        ]);
        if (!peer) return cb?.({ error: 'User not found' });

        const callerBlockedPeer = caller?.blockedUsers?.map(String).includes(String(toUserId));
        const peerBlockedCaller = peer?.blockedUsers?.map(String).includes(String(userId));
        if (callerBlockedPeer || peerBlockedCaller) {
          return cb?.({ error: 'Cannot call this user' });
        }

        let callDoc = null;
        if (chatId) {
          callDoc = await Call.create({
            chat: chatId,
            caller: userId,
            callee: toUserId,
            type: type === 'audio' ? 'audio' : 'video',
            status: 'ringing',
          });
        }

        relayToUser(io, toUserId, 'call_incoming', {
          callId,
          fromUserId: userId,
          chatId,
          type: type === 'audio' ? 'audio' : 'video',
          dbCallId: callDoc?._id,
        });
        relayToUser(io, toUserId, 'notification', {
          kind: 'call',
          title: 'Incoming call',
          body: 'Someone is calling you',
          callId,
          fromUserId: userId,
        });
        cb?.({ ok: true, dbCallId: callDoc?._id });
      } catch (e) {
        console.error('[socket] call_initiate:', e.message);
        cb?.({ error: e.message });
      }
    });

    socket.on('call_accept', ({ toUserId, callId }) => {
      relayToUser(io, toUserId, 'call_accepted', { callId, fromUserId: userId });
    });

    socket.on('call_reject', async ({ toUserId, callId, dbCallId }) => {
      relayToUser(io, toUserId, 'call_rejected', { callId, fromUserId: userId });
      if (dbCallId) {
        await Call.findByIdAndUpdate(dbCallId, { status: 'rejected', endedAt: new Date() });
      }
    });

    socket.on('call_offer', ({ toUserId, callId, sdp }) => {
      relayToUser(io, toUserId, 'call_offer', { callId, sdp, fromUserId: userId });
    });

    socket.on('call_answer', ({ toUserId, callId, sdp }) => {
      relayToUser(io, toUserId, 'call_answer', { callId, sdp, fromUserId: userId });
    });

    socket.on('ice_candidate', ({ toUserId, callId, candidate }) => {
      relayToUser(io, toUserId, 'ice_candidate', { callId, candidate, fromUserId: userId });
    });

    socket.on('call_end', async ({ toUserId, callId, dbCallId }) => {
      relayToUser(io, toUserId, 'call_ended', { callId, fromUserId: userId });
      if (dbCallId) {
        await Call.findByIdAndUpdate(dbCallId, { status: 'ended', endedAt: new Date() });
      }
    });

    socket.on('call_connected', async ({ dbCallId }) => {
      if (dbCallId) {
        await Call.findByIdAndUpdate(dbCallId, { status: 'accepted', startedAt: new Date() });
      }
    });

    socket.on('join_call_room', ({ callId }) => {
      socket.join(`call:${callId}`);
      socket.to(`call:${callId}`).emit('user_joined_call', { userId });
    });

    socket.on('leave_call_room', ({ callId }) => {
      socket.leave(`call:${callId}`);
      socket.to(`call:${callId}`).emit('user_left_call', { userId });
    });

    // ── Disconnect ──────────────────────────────────────────────────────
    socket.on('disconnect', async () => {
      // Check if user still has OTHER sockets open on THIS instance.
      // If they do, don't mark offline — they're still connected.
      const rooms = io.sockets.adapter.rooms.get(`user:${userId}`);
      const stillConnected = rooms && rooms.size > 0;

      if (!stillConnected) {
        // Redis: remove presence key immediately
        await setOffline(userId);

        // MongoDB: only update lastSeen on actual disconnect (not on every connect)
        await User.findByIdAndUpdate(userId, { lastSeen: new Date() });

        // Broadcast "offline" to all chat partners
        await broadcastPresence(io, userId, false, chats);
      }
    });
  });
}
