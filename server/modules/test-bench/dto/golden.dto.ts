import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from 'class-validator';
import {
  GOLDEN_EVAL_ENGINES,
  GOLDEN_EVAL_SCOPES,
  GOLDEN_LABEL_SLOTS,
  GOLDEN_TRUTH_CODES,
  GOLDEN_TRUTH_VERDICTS,
  type GoldenDecideRequest,
  type GoldenEvalStartRequest,
  type GoldenEvalStepRequest,
  type GoldenLabelRequest,
  type GoldenSampleRequest,
} from '@shared/api.interface';

export class GoldenSampleDto implements GoldenSampleRequest {
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class GoldenLabelDto implements GoldenLabelRequest {
  @IsIn(GOLDEN_LABEL_SLOTS)
  slot!: 'a' | 'b';

  @IsIn(GOLDEN_TRUTH_VERDICTS)
  verdict!: 'pass' | 'fail' | 'unsupported';

  @IsIn(GOLDEN_TRUTH_CODES)
  code!:
    | 'meets_requirements'
    | 'off_topic'
    | 'empty_talk'
    | 'incomplete'
    | 'conflict'
    | 'other'
    | 'unsupported_capability'
    | 'evidence_missing';

  @IsOptional()
  @IsString()
  reason?: string;
}

export class GoldenDecideDto implements GoldenDecideRequest {
  @IsIn(GOLDEN_TRUTH_VERDICTS)
  verdict!: 'pass' | 'fail' | 'unsupported';

  @IsIn(GOLDEN_TRUTH_CODES)
  code!:
    | 'meets_requirements'
    | 'off_topic'
    | 'empty_talk'
    | 'incomplete'
    | 'conflict'
    | 'other'
    | 'unsupported_capability'
    | 'evidence_missing';

  @IsOptional()
  @IsString()
  reason?: string;
}

export class GoldenEvalStartDto implements GoldenEvalStartRequest {
  @IsString()
  promptVersion!: string;

  @IsIn(GOLDEN_EVAL_SCOPES)
  scope!: 'dev' | 'holdout' | 'all' | 'items';

  @IsIn(GOLDEN_EVAL_ENGINES)
  engines!: 'ai' | 'both';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  itemIds?: string[];
}

export class GoldenEvalStepDto implements GoldenEvalStepRequest {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(4)
  limit?: number;

  @IsOptional()
  @IsBoolean()
  retryFailed?: boolean;
}

export class GoldenEvalRetryDto {
  @IsArray()
  @IsInt({ each: true })
  seqs!: number[];
}
