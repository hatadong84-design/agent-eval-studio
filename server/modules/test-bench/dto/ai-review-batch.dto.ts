import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { AiReviewBatchRequest } from '@shared/api.interface';

export class AiReviewBatchDto implements AiReviewBatchRequest {
  @IsString()
  batchId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  limit?: number;

  @IsOptional()
  @IsBoolean()
  onlyFailed?: boolean;
}
