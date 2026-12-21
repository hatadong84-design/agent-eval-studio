import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsUUID,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  TEST_RISK_LEVELS,
  type CreateTestCaseItem,
  type CreateTestCasesRequest,
} from '@shared/api.interface';

export class CreateTestCaseDto implements CreateTestCaseItem {
  @IsString()
  @MaxLength(20000)
  content!: string;

  @IsOptional()
  @IsIn(TEST_RISK_LEVELS)
  riskLevel?: 'Q' | 'B' | 'A' | 'A1' | 'A2' | 'A3' | 'A4';

  @IsOptional()
  @IsIn(['none', 'half', 'full'])
  evidenceMode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  capability?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  note?: string;

  @IsOptional()
  @IsUUID()
  groupId?: string | null;
}

export class CreateTestCasesDto implements CreateTestCasesRequest {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CreateTestCaseDto)
  cases!: CreateTestCaseDto[];
}
