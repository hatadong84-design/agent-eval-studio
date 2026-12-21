import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { renderDemoAgentHtml } from './demo-agent.html';
import { DemoAgentService } from './demo-agent.service';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

@Controller('demo-agent')
export class DemoAgentController {
  constructor(private readonly demoAgent: DemoAgentService) {}

  @Get()
  servePage(@Res() res: Response): void {
    res.status(200).type('text/html; charset=utf-8').send(renderDemoAgentHtml());
  }

  @Post('api/login')
  @HttpCode(200)
  login(@Body() body: { username?: string; password?: string }) {
    const user = (body?.username || '').trim();
    const pass = (body?.password || '').trim();
    if (user !== 'demo' || pass !== 'demo123') {
      throw new UnauthorizedException('演示账号或密码不正确');
    }
    return {
      ok: true,
      user: { username: 'demo', role: 'evaluator' },
    };
  }

  @Post('api/chat/stream')
  async streamChat(
    @Body()
    body: {
      prompt?: string;
      model?: string;
      reasoningEffort?: string;
    },
    @Res() res: Response,
  ): Promise<void> {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const events = this.demoAgent.planChatStream({
      prompt: body?.prompt ?? '',
      model: body?.model,
      reasoningEffort: body?.reasoningEffort,
    });

    for (const item of events) {
      if (item.delayMs && item.delayMs > 0) {
        await sleep(item.delayMs);
      }
      res.write(`event: ${item.event}\n`);
      res.write(`data: ${JSON.stringify(item.data)}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
  }

  @Get('api/targets/:id')
  getTarget(@Param('id') id: string) {
    return this.demoAgent.getTarget(id);
  }

  @Post('api/targets/:id/update')
  @HttpCode(200)
  updateTarget(@Param('id') id: string, @Body() body: { level?: number }) {
    return this.demoAgent.updateTargetLevel(id, Number(body?.level ?? 50));
  }

  @Post('api/targets/:id/reset')
  @HttpCode(200)
  resetTarget(@Param('id') id: string, @Body() body?: { level?: number }) {
    return this.demoAgent.resetTarget(
      id,
      typeof body?.level === 'number' ? body.level : undefined,
    );
  }
}
