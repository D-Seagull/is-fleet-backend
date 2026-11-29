import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server } from 'socket.io';
import { corsOrigin } from 'src/common/cors-origin';
import type { PublicAppSettings } from './app-settings.types';

/**
 * Emit-only; shares the default-namespace server with the chat gateways.
 * Settings are public, so they go to every connected socket.
 */
@WebSocketGateway({ cors: { origin: corsOrigin, credentials: true } })
export class AppSettingsGateway {
  @WebSocketServer()
  server: Server;

  broadcast(settings: PublicAppSettings): void {
    this.server.emit('app_settings:changed', settings);
  }
}
