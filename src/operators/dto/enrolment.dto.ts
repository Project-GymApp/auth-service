import { IsString, Length } from 'class-validator';

export class EnrolmentDto {
  @IsString() @Length(1, 200) link!: string;
}
