import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import type {
  AssignTestCaseGroupRequest,
  CreateTestCaseGroupRequest,
  UpdateTestCaseGroupRequest,
} from '@shared/api.interface';

export class CreateTestCaseGroupDto implements CreateTestCaseGroupRequest {
  @IsString()
  @MaxLength(64)
  name!: string;
}

export class UpdateTestCaseGroupDto implements UpdateTestCaseGroupRequest {
  @IsString()
  @MaxLength(64)
  name!: string;
}

export class AssignTestCaseGroupDto implements AssignTestCaseGroupRequest {
  @IsOptional()
  @IsUUID()
  groupId!: string | null;

  @IsArray()
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  @Type(() => Number)
  seqs!: number[];
}
