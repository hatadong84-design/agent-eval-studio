import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { GlobalExceptionFilter } from './common/filters/exception.filter';
import { PlatformCoreModule } from './platform-core';
import { BrowserRuntimeModule } from './modules/browser-runtime/browser-runtime.module';
import { DemoAgentModule } from './modules/demo-agent/demo-agent.module';
import { RuntimeEnvModule } from './modules/runtime-env/runtime-env.module';
import { TestBenchModule } from './modules/test-bench/test-bench.module';
import { ViewModule } from './modules/view/view.module';

@Module({
  imports: [
    PlatformCoreModule,
    RuntimeEnvModule,
    BrowserRuntimeModule,
    DemoAgentModule,
    TestBenchModule,
    // Fallback SPA route module must stay last
    ViewModule,
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
  ],
})
export class AppModule {}
