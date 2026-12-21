import { IsArray, IsInt, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';

export class BackfillCaseModulesDto {
  @IsOptional()
  @IsArray()
  @IsInt({ each: true })
  seqs?: number[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  aiLimit?: number;
}
