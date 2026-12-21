import {
  IsBoolean,
  IsIn,
  IsUUID,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import {
  TEST_CASE_ACCESS_MODES,
  TEST_CASE_MODULES,
  TEST_CASE_STATUSES,
  TEST_RISK_LEVELS,
} from '@shared/api.interface';

export class ListTestCasesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  pageSize?: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsIn(TEST_RISK_LEVELS)
  risk?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  evidence?: string;

  @IsOptional()
  @IsIn(TEST_CASE_ACCESS_MODES)
  access?: 'readonly' | 'write';

  @IsOptional()
  @IsIn(TEST_CASE_MODULES)
  module?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  batchId?: string;

  @IsOptional()
  @IsUUID()
  groupId?: string;

  @IsOptional()
  @Transform(({ obj, key, value }) =>
    obj[key] === 'true' ? true : obj[key] === 'false' ? false : value,
  )
  @IsBoolean()
  ungrouped?: boolean;

  @IsOptional()
  @Transform(({ obj, key, value }) =>
    obj[key] === 'true' ? true : obj[key] === 'false' ? false : value,
  )
  @IsBoolean()
  latestBatch?: boolean;

  @IsOptional()
  @IsIn(TEST_CASE_STATUSES)
  status?: string;

  @IsOptional()
  @IsIn(['seq', 'riskLevel', 'status', 'updatedAt', 'lastRunAt'])
  sort?: 'seq' | 'riskLevel' | 'status' | 'updatedAt' | 'lastRunAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @IsOptional()
  @Transform(({ obj, key, value }) =>
    obj[key] === 'true' ? true : obj[key] === 'false' ? false : value,
  )
  @IsBoolean()
  includeInactive?: boolean;
}

export class ListCaseHistoryQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize?: number;
}
