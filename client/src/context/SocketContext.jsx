import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { io } from 'socket.io-client';
import { useAuth } from './AuthContext.jsx';

const SocketContext = createContext(null);

// Connect directly to the backend to avoid Vite WebSocket proxy noise.
// VITE_API_URL is set in client/.env (e.g. http://localhost:4000)
const SERVER_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

export function SocketProvider({ children }) {
  const { token } = useAuth();
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!token) {
      setSocket((prev) => {
        prev?.disconnect();
        return null;
      });
      setConnected(false);
      return;
    }

    const s = io(SERVER_URL, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    s.on('connect', onConnect);
    s.on('disconnect', onDisconnect);
    setSocket(s);

    // Heartbeat: refresh Redis presence TTL every 30 s.
    // Prevents active-but-idle users from being marked offline
    // before the server's 90-second TTL expires.
    const heartbeat = setInterval(() => {
      if (s.connected) s.emit('heartbeat');
    }, 30_000);

    return () => {
      clearInterval(heartbeat);
      s.off('connect', onConnect);
      s.off('disconnect', onDisconnect);
      s.disconnect();
      setConnected(false);
      setSocket(null);
    };
  }, [token]);

  const value = useMemo(
    () => ({
      socket,
      connected,
    }),
    [socket, connected]
  );

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}

export function useSocket() {
  return useContext(SocketContext);
}
