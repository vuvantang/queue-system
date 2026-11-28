import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import db from './db.js';
import { getQueueStatusCached, invalidateQueueStatus } from './services/ticket.service.js';
import { isOriginAllowed } from './middleware/origin.js';
import { TokenBucket, envInt } from './utils/throttle.js';

let io: Server;

const MAX_AREA_ROOMS_PER_SOCKET = 5;
// Anonymous clients: cap concurrent sockets per IP and the rate of queue snapshot requests per socket.
const MAX_SOCKETS_PER_IP = envInt('SOCKET_MAX_PER_IP', 30);
const STATUS_BURST = envInt('SOCKET_STATUS_BURST', 10);
const STATUS_REFILL_PER_SEC = envInt('SOCKET_STATUS_PER_SEC', 2);
const socketsPerIp = new Map<string, number>();

function clientIp(socket: Socket): string {
  return socket.handshake.address || 'unknown';
}

/** Coerce a client-supplied area id to the id of an existing area, or null. */
function toAreaId(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,10}$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const row = db.prepare('SELECT id FROM areas WHERE id = ?').get(n) as { id: number } | undefined;
  return row ? row.id : null;
}

function areaRoomCount(socket: Socket): number {
  let n = 0;
  for (const r of socket.rooms) if (r.startsWith('area:')) n++;
  return n;
}

export function initSocket(server: HttpServer): Server {
  io = new Server(server, {
    maxHttpBufferSize: 16 * 1024,
    cors: {
      origin: (origin, cb) => cb(null, isOriginAllowed(origin, undefined)),
      methods: ['GET', 'POST'],
    },
    // CORS does not apply to websocket upgrades: enforce the same origin policy here.
    allowRequest: (req, cb) => cb(null, isOriginAllowed(req.headers.origin, req.headers.host)),
  });

  io.use((socket, next) => {
    const ip = clientIp(socket);
    const n = socketsPerIp.get(ip) ?? 0;
    if (n >= MAX_SOCKETS_PER_IP) { next(new Error('Quá nhiều kết nối')); return; }
    socketsPerIp.set(ip, n + 1);
    socket.on('disconnect', () => {
      const left = (socketsPerIp.get(ip) ?? 1) - 1;
      if (left <= 0) socketsPerIp.delete(ip); else socketsPerIp.set(ip, left);
    });
    next();
  });

  io.on('connection', (socket: Socket) => {
    console.log(`Client connected: ${socket.id}`);

    // Rate-limit queue snapshots per socket. Requests over budget are coalesced into
    // one deferred snapshot per area, so legitimate clients still end up up to date.
    const bucket = new TokenBucket(STATUS_BURST, STATUS_REFILL_PER_SEC);
    const pending = new Map<number, NodeJS.Timeout>();
    const sendStatus = (areaId: number) => {
      if (pending.has(areaId)) return;
      if (!bucket.take()) {
        pending.set(areaId, setTimeout(() => {
          pending.delete(areaId);
          if (socket.connected) sendStatus(areaId);
        }, Math.max(50, bucket.msUntilToken())));
        return;
      }
      try {
        socket.emit('queue:status', getQueueStatusCached(areaId));
      } catch (err) {
        console.error('Error getting queue status:', err);
      }
    };
    socket.on('disconnect', () => { for (const t of pending.values()) clearTimeout(t); pending.clear(); });

    // Client joins an area room
    socket.on('join:area', (rawAreaId: unknown) => {
      const areaId = toAreaId(rawAreaId);
      if (areaId === null) return;
      const room = `area:${areaId}`;
      if (!socket.rooms.has(room)) {
        if (areaRoomCount(socket) >= MAX_AREA_ROOMS_PER_SOCKET) return;
        socket.join(room);
        console.log(`${socket.id} joined ${room}`);
      }

      // Send current queue status
      sendStatus(areaId);
    });

    socket.on('leave:area', (rawAreaId: unknown) => {
      const n = Number(rawAreaId);
      if (Number.isSafeInteger(n) && n > 0) socket.leave(`area:${n}`);
    });

    socket.on('request:status', (rawAreaId: unknown) => {
      const areaId = toAreaId(rawAreaId);
      if (areaId === null) return;
      sendStatus(areaId);
    });

    socket.on('disconnect', () => {
      console.log(`Client disconnected: ${socket.id}`);
    });
  });

  return io;
}

export function broadcast(room: string, event: string, data: any): void {
  // Any event broadcast to an area means its queue changed: drop the cached snapshot.
  if (room === 'all') invalidateQueueStatus();
  else if (room.startsWith('area:')) invalidateQueueStatus(Number(room.slice(5)));
  if (!io) return;

  if (room === 'all') {
    io.emit(event, data);
  } else {
    io.to(room).emit(event, data);
  }
}
