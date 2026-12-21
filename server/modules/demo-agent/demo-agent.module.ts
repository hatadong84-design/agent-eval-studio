import { Module } from '@nestjs/common';
import { DemoAgentController } from './demo-agent.controller';
import { DemoAgentService } from './demo-agent.service';

@Module({
  controllers: [DemoAgentController],
  providers: [DemoAgentService],
  exports: [DemoAgentService],
})
export class DemoAgentModule {}
