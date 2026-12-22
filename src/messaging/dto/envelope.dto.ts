import { IsISO8601, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID } from 'class-validator';

/** The platform's event envelope, as consumed. Other fields are ignored. */
export class EnvelopeDto {
  @IsString() @IsNotEmpty() eventId!: string;
  @IsString() @IsNotEmpty() eventType!: string;
  @IsUUID('loose') tenantId!: string;
  @IsISO8601() occurredAt!: string;
  @IsOptional() @IsString() traceparent?: string;
  @IsObject() payload!: Record<string, unknown>;
}
