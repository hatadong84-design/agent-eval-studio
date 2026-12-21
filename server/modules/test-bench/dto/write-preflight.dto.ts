import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import type { TestWritePreflightRequest } from '@shared/api.interface';

export class WritePreflightDto implements TestWritePreflightRequest {
  @IsString()
  sn!: string;

  @IsOptional()
  @IsString()
  groupId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  bright?: number;
}
