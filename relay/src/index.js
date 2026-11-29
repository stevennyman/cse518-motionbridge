export class Room {
  constructor(ctx) {
    this.ctx = ctx;
  }

  fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  webSocketMessage(sender, message) {
    if (typeof message !== 'string' || message.length > 128 * 1024) {
      sender.close(1009, 'Message too large or unsupported');
      return;
    }
    for (const socket of this.ctx.getWebSockets()) {
      if (socket === sender) continue;
      try { socket.send(message); } catch { socket.close(); }
    }
  }

  webSocketClose(socket) {
    socket.close();
  }
}

export default {
  async fetch(request, env) {
    const match = new URL(request.url).pathname.match(/^\/room\/([A-Z0-9]{6,10})$/i);
    if (!match) return new Response('Not found', { status: 404 });
    const room = env.ROOMS.idFromName(match[1].toUpperCase());
    return env.ROOMS.get(room).fetch(request);
  }
};
