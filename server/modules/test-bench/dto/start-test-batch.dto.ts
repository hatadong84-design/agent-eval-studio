import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import type { StartTestBatchRequest } from '@shared/api.interface';
import {
  TEST_BATCH_SCOPES,
  TEST_REASONING_EFFORTS,
  TEST_RUN_TYPES,
  TEST_SAFETY_LEVELS,
} from '@shared/api.interface';

export class StartTestBatchDto implements StartTestBatchRequest {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Type(() => Number)
  caseSeqs?: number[];

  @IsOptional()
  @IsIn(TEST_BATCH_SCOPES)
  scope?:
    | 'pending'
    | 'all'
    | 'review'
    | 'fail'
    | 'custom'
    | 'module'
    | 'group';

  @IsOptional()
  @IsUUID()
  groupId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  @IsOptional()
  @IsIn(TEST_SAFETY_LEVELS)
  safety?: 'readonly' | 'controlled';

  @IsOptional()
  @IsBoolean()
  confirmedA?: boolean;

  @IsOptional()
  @IsIn(TEST_RUN_TYPES)
  runType?: 'official' | 'dev_test';

  @IsOptional()
  @IsString()
  @MaxLength(128)
  @Matches(/^[^\r\n]*$/u, { message: '目标模型名称不能换行' })
  targetModel?: string;

  @IsOptional()
  @IsIn(TEST_REASONING_EFFORTS)
  targetReasoningEffort?: 'low' | 'medium' | 'high';
}

export class ListTestBatchesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  limit?: number;

  @IsOptional()
  @Transform(({ obj, key, value }) =>
    obj[key] === 'true' ? true : obj[key] === 'false' ? false : value,
  )
  @IsBoolean()
  includeDev?: boolean;

  @IsOptional()
  @IsString()
  model?: string;
}
