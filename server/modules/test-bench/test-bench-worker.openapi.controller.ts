import { Controller } from '@nestjs/common';
import { TestBenchWorkerControllerBase } from './test-bench-worker.controller.base';

@Controller('openapi/test/worker')
export class TestBenchWorkerOpenApiController extends TestBenchWorkerControllerBase {}
