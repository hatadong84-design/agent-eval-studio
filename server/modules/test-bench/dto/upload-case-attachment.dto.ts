import { IsOptional, IsString, MaxLength } from 'class-validator';
import type { UploadCaseAttachmentRequest } from '@shared/api.interface';

export class UploadCaseAttachmentDto implements UploadCaseAttachmentRequest {
  @IsString()
  @MaxLength(200)
  fileName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  contentType?: string;

  @IsString()
  @MaxLength(1_000_000)
  contentBase64!: string;
}
