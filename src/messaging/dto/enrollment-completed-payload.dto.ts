import { IsUUID } from 'class-validator';

/** `billing.enrollment.completed`. Other fields are ignored. */
export class EnrollmentCompletedPayloadDto {
  @IsUUID('loose') clientId!: string;
}
