import { IsBoolean } from 'class-validator';
import type { UpdateExecutorSettingsRequest } from '@shared/api.interface';

export class UpdateExecutorSettingsDto implements UpdateExecutorSettingsRequest {
  @IsBoolean()
  autoResume!: boolean;
}
