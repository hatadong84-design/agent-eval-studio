import { IsIn, IsOptional } from 'class-validator';
import { TEST_REPORT_KINDS } from '@shared/api.interface';

export class GenerateTestReportDto {
  @IsOptional()
  @IsIn(TEST_REPORT_KINDS)
  kind?: 'light' | 'full';
}
