import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppConfig } from './config/app-config.js';

/** HTTP settings shared by the server entry point and the integration tests. */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get(AppConfig);
  app.setGlobalPrefix('api');
  app.disable('x-powered-by');
  // The web container's nginx sits in front of the API; trust one proxy hop for client IPs.
  app.set('trust proxy', 1);
  app.useBodyParser('json', { limit: '64kb' });
  if (config.corsOrigin) {
    app.enableCors({ origin: config.corsOrigin.split(',').map((origin) => origin.trim()) });
  }
}
