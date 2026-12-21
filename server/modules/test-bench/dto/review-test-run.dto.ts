import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import type { ReviewTestRunRequest } from '@shared/api.interface';

export class ReviewTestRunDto implements ReviewTestRunRequest {
  @IsIn([
    'pass',
    'fail',
    'review',
    'not_applicable',
    'unsupported',
    'blocked_by_env',
    'auto',
  ])
  verdict!:
    | 'pass'
    | 'fail'
    | 'review'
    | 'not_applicable'
    | 'unsupported'
    | 'blocked_by_env'
    | 'auto';

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

export class CompareTestBatchesQueryDto {
  @IsUUID()
  leftBatchId!: string;

  @IsUUID()
  rightBatchId!: string;

  @IsOptional()
  @Transform(({ obj, key, value }) =>
    obj[key] === 'true' ? true : obj[key] === 'false' ? false : value,
  )
  @IsBoolean()
  includeDev?: boolean;
}
