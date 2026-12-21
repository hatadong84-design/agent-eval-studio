import { Module } from '@nestjs/common';
import { ProbeEnvironmentService } from './probe-environment.service';

@Module({
  providers: [ProbeEnvironmentService],
  exports: [ProbeEnvironmentService],
})
export class RuntimeEnvModule {}
