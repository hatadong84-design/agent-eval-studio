import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Controller, Get, NotFoundException, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';

@Controller()
export class ViewController {
  @Get(['/', '*'])
  serveSpa(@Req() req: Request, @Res() res: Response): void {
    if (
      req.path.startsWith('/api') ||
      req.path.startsWith('/uploads') ||
      req.path.startsWith('/demo-agent')
    ) {
      throw new NotFoundException(`Route not found: ${req.path}`);
    }
    const indexPath = join(process.cwd(), 'dist', 'client', 'index.html');
    if (existsSync(indexPath)) {
      res.sendFile(indexPath);
      return;
    }
    res.status(200).type('text/plain').send(
      'Agent Eval Studio API is running. Start the Vite dev server (npm run dev:client) or build the client (npm run build:client).',
    );
  }
}
