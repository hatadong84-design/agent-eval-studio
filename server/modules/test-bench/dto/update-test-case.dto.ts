import {
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import {
  TEST_RISK_LEVELS,
  type UpdateTestCaseRequest,
} from '@shared/api.interface';

export class UpdateTestCaseDto implements UpdateTestCaseRequest {
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  content?: string;

  @IsOptional()
  @IsIn(TEST_RISK_LEVELS)
  riskLevel?: 'Q' | 'B' | 'A' | 'A1' | 'A2' | 'A3' | 'A4';

  @IsOptional()
  @IsIn(['none', 'half', 'full'])
  evidenceMode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  attachment?: string;

  @IsOptional()
  @IsUUID()
  groupId?: string | null;
}
