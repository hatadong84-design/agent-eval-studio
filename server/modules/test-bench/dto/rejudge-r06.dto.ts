import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import type { RejudgeR06Request } from '@shared/api.interface';

export class RejudgeR06Dto implements RejudgeR06Request {
  @IsOptional()
  @IsString()
  @IsUUID()
  batchId?: string;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}
