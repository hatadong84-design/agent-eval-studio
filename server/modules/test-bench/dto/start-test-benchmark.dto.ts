import {
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import type {
  StartTestBenchmarkRequest,
  TestBenchmarkCombo,
} from '@shared/api.interface';
import { StartTestBatchDto } from './start-test-batch.dto';

export class BenchmarkComboDto implements TestBenchmarkCombo {
  @IsString()
  @MaxLength(128)
  modelId!: string;

  reasoningEffort!: 'low' | 'medium' | 'high';
}

export class StartTestBenchmarkDto
  extends StartTestBatchDto
  implements StartTestBenchmarkRequest
{
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BenchmarkComboDto)
  combos!: BenchmarkComboDto[];

  @IsOptional()
  @IsUUID()
  datasetId?: string;
}

export class RerunBenchmarkSlotDto {
  @IsOptional()
  @Type(() => Number)
  order?: number;

  @IsOptional()
  @IsUUID()
  batchId?: string;
}
