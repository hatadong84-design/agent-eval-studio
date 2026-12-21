import { Global, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import {
  DRIZZLE_DATABASE,
  DatabaseHealthService,
  PG_POOL,
  createDrizzleDatabase,
  createPgPool,
} from './database.service';
import { CapabilityService, LlmClientService } from './llm-client.service';
import {
  LocalContextMiddleware,
  RequestContextService,
} from './local-context.middleware';
import { LocalStorageService } from './local-storage.service';

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      useFactory: () => createPgPool(),
    },
    {
      provide: DRIZZLE_DATABASE,
      inject: [PG_POOL],
      useFactory: (pool) => createDrizzleDatabase(pool),
    },
    DatabaseHealthService,
    LlmClientService,
    CapabilityService,
    LocalStorageService,
    RequestContextService,
    LocalContextMiddleware,
  ],
  exports: [
    PG_POOL,
    DRIZZLE_DATABASE,
    DatabaseHealthService,
    LlmClientService,
    CapabilityService,
    LocalStorageService,
    RequestContextService,
    LocalContextMiddleware,
  ],
})
export class PlatformCoreModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(LocalContextMiddleware).forRoutes('*');
  }
}
