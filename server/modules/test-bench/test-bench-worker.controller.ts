import { Controller } from '@nestjs/common';
import { TestBenchWorkerControllerBase } from './test-bench-worker.controller.base';

@Controller('api/test/worker')
export class TestBenchWorkerController extends TestBenchWorkerControllerBase {}
