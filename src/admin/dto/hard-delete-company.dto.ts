import { IsString, MaxLength } from 'class-validator';

/** The company's exact name, typed by the admin to confirm the hard delete. */
export class HardDeleteCompanyDto {
  @IsString()
  @MaxLength(300)
  confirmName!: string;
}
