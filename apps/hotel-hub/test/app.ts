import type { INestApplication, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Pool } from 'pg';
import { AppModule } from '../src/app.module';
import { PG_POOL } from '../src/db/tokens';
import { DomainErrorFilter } from '../src/domain-error';
import { configureHttp, HTTP_OPTIONS } from '../src/http';
import { createTestDb, type TestDb } from './db';

export interface TestAppOptions {
  /** Extra controllers (test-only routes). */
  controllers?: Type[];
  /** Environment for src/http.ts (HUB_WEB_ORIGIN, HUB_TRUSTED_PROXY); defaults to an empty one. */
  env?: Record<string, string | undefined>;
  /** Runs the app on this pool instead of the worker's test database (the "no database" case). */
  pool?: Pool;
}

export interface TestApp {
  app: INestApplication;
  /** The worker's migrated database; null when `pool` was given. */
  testDb: TestDb | null;
}

// Boots the hub wired like main.ts (same HTTP rules and global filter). Closing the app ends the pool.
export async function createTestApp(opts: TestAppOptions = {}): Promise<TestApp> {
  const testDb = opts.pool ? null : await createTestDb();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule], controllers: opts.controllers ?? [] })
    .overrideProvider(PG_POOL)
    .useValue(opts.pool ?? testDb!.pool)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>(HTTP_OPTIONS);
  configureHttp(app, opts.env ?? {});
  app.useGlobalFilters(new DomainErrorFilter());
  await app.init();
  return { app, testDb };
}
