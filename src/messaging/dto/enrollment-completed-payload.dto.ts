import { IsUUID } from 'class-validator';

export class EnrollmentCompletedPayloadDto {
  @IsUUID('loose') clientId!: string;
}
