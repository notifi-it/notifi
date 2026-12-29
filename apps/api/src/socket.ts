import { DurableObject } from 'cloudflare:workers';
import type { Env } from './types.js';

export class DeviceSocket extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async notify(seq: number, pushed: boolean): Promise<void> {
    const frame = JSON.stringify({ type: 'message', latest_id: seq, pushed });
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(frame);
      } catch {
      }
    }
  }

  webSocketMessage(): void {}

  webSocketClose(socket: WebSocket, code: number): void {
    socket.close(code === 1006 ? 1000 : code);
  }
}
