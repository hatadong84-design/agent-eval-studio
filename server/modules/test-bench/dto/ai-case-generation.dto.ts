import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  AI_CASE_GENERATION_MODULES,
  type AiCaseCandidateQualityRequest,
  type AiCaseGenerationConfirmItem,
  type AiCaseGenerationModule,
  ConfirmAiCaseGenerationRequest,
  CreateAiCaseGenerationRequest,
  PreviewAiCaseGenerationRequest,
  ReplaceAiCaseGenerationRequest,
} from '@shared/api.interface';

export class CreateAiCaseGenerationDto
  implements CreateAiCaseGenerationRequest {
  @Type(() => Number)
  @IsInt()
  @Min(3)
  @Max(8)
  count!: number;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  prompt?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @Type(() => String)
  @IsIn(AI_CASE_GENERATION_MODULES, { each: true })
  targetModules?: AiCaseGenerationModule[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  targetCapabilities?: string[];
}

export class AiCaseGenerationConfirmItemDto
  implements AiCaseGenerationConfirmItem {
  @IsString()
  id!: string;

  @IsString()
  @MaxLength(500)
  content!: string;

  @IsString()
  @IsIn(['Q', 'B'])
  riskLevel!: 'Q' | 'B';

  @IsString()
  @IsIn(['none', 'half', 'full'])
  evidenceMode!: string;
}

export class ConfirmAiCaseGenerationDto
  implements ConfirmAiCaseGenerationRequest {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  candidateIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => AiCaseGenerationConfirmItemDto)
  candidates?: AiCaseGenerationConfirmItemDto[];
}

export class PreviewAiCaseGenerationDto
  implements PreviewAiCaseGenerationRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @ValidateNested({ each: true })
  @Type(() => AiCaseGenerationConfirmItemDto)
  candidates!: AiCaseGenerationConfirmItemDto[];
}

export class AiCaseCandidateQualityDto implements AiCaseCandidateQualityRequest {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @IsString({ each: true })
  candidateIds!: string[];
}

export class ReplaceAiCaseGenerationDto
  implements ReplaceAiCaseGenerationRequest {
  @IsString()
  candidateId!: string;
}
