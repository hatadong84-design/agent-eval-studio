import { IsIn, IsString, MaxLength } from 'class-validator';
import type {
  ImportTestCasesDatasetRequest,
  TestCaseDatasetFormat,
} from '@shared/api.interface';

export class ImportTestCasesDatasetDto implements ImportTestCasesDatasetRequest {
  @IsIn(['jsonl', 'csv', 'yaml'])
  format!: TestCaseDatasetFormat;

  @IsString()
  @MaxLength(2_000_000)
  content!: string;
}
