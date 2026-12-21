import { Module } from '@nestjs/common';
import { BrowserRuntimeService } from './browser-runtime.service';

@Module({
  providers: [BrowserRuntimeService],
  exports: [BrowserRuntimeService],
})
export class BrowserRuntimeModule {}
