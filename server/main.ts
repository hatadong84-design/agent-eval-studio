import 'dotenv/config';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Logger, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { LocalStorageService } from './platform-core';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    abortOnError: process.env.NODE_ENV !== 'development',
  });

  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: false,
    }),
  );

  // 挂载本地文件存储目录至 /uploads/* 供前端回显截图
  const storage = app.get(LocalStorageService);
  mkdirSync(storage.rootDir, { recursive: true });
  app.useStaticAssets(storage.rootDir, { prefix: '/uploads/' });

  // 生产模式挂载构建后的静态前端资源
  const clientDistDir = join(process.cwd(), 'dist', 'client');
  if (existsSync(clientDistDir)) {
    app.useStaticAssets(clientDistDir);
  }

  const logger = new Logger('Bootstrap');
  const host = (process.env.HOST || process.env.SERVER_HOST || '').trim();
  const port = Number(process.env.PORT || process.env.SERVER_PORT || '3000');

  if (host) {
    await app.listen(port, host);
  } else {
    await app.listen(port);
  }
  const displayHost = host || 'localhost';
  logger.log(`Agent Eval Studio API running at http://${displayHost}:${port}/api`);
  logger.log(`Uploads static mount ready at http://${displayHost}:${port}/uploads/`);
}

bootstrap();
