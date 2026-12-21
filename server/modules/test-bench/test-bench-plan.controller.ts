import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { CanRole, NeedLogin } from '@server/platform-core';
import type {
  StartTestPlanRequest,
  StartTestPlanResponse,
  TestPlan,
  TestPlanListResponse,
} from '@shared/api.interface';
import { TestBenchPlanService } from './test-bench-plan.service';

@Controller('api/test')
@NeedLogin()
export class TestBenchPlanController {
  constructor(private readonly plans: TestBenchPlanService) {}

  @Get('plans')
  async list(): Promise<TestPlanListResponse> {
    return { items: await this.plans.listPlans() };
  }

  @CanRole(['test_operator'])
  @Post('plans')
  async create(
    @Req() req: Request,
    @Body() dto: StartTestPlanRequest,
  ): Promise<StartTestPlanResponse> {
    return { plan: await this.plans.createPlan(dto, req.userContext.userId) };
  }

  @Get('plans/:id')
  detail(@Param('id') id: string): Promise<TestPlan> {
    return this.plans.getPlan(id);
  }

  @CanRole(['test_operator'])
  @Post('plans/:id/start')
  async start(@Param('id') id: string): Promise<StartTestPlanResponse> {
    return { plan: await this.plans.startPlan(id) };
  }

  @CanRole(['test_operator'])
  @Post('plans/:id/pause')
  async pause(
    @Param('id') id: string,
    @Body() body: { mode?: 'now' | 'graceful' },
  ): Promise<StartTestPlanResponse> {
    const mode = body?.mode === 'graceful' ? 'graceful' : 'now';
    return { plan: await this.plans.pausePlan(id, mode) };
  }

  @CanRole(['test_operator'])
  @Post('plans/:id/cancel')
  async cancel(@Param('id') id: string): Promise<StartTestPlanResponse> {
    return { plan: await this.plans.cancelPlan(id) };
  }
}
