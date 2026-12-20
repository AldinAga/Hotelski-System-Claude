import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { bootOrDegrade } from './boot';
import { PG_POOL } from './db/tokens';
import { migrate } from './db/migrate';
import { DomainErrorFilter } from './domain-error';
import { configureHttp, HTTP_OPTIONS } from './http';
import { assertHubProductionConfig } from './production-guard';

const port = Number(process.env.HOTEL_HUB_API_PORT ?? 4210);

async function bootstrap(): Promise<void> {
  // HUB_ENV is required; production refuses a staging URL or root key set (src/production-guard.ts).
  assertHubProductionConfig(process.env);
  // abortOnError: false makes Nest throw instead of exiting, so a failed provider reaches bootOrDegrade.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { abortOnError: false, ...HTTP_OPTIONS });
  try {
    configureHttp(app);
    app.useGlobalFilters(new DomainErrorFilter());
    app.enableShutdownHooks();
    // Migrations before the port opens: nothing is served from a half-migrated schema.
    await migrate(app.get(PG_POOL));
    await app.listen(port);
  } catch (err) {
    await app.close().catch(() => undefined);
    throw err;
  }
}

// A failed start keeps the process alive with every request answering 503
// (boot.ts), so the container is Up (unhealthy) instead of crash-looping.
void bootOrDegrade(bootstrap, { port, log: (line) => console.error(line) });
