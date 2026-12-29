import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** The person's exact full name, typed by the admin to confirm. */
export class HardDeleteUserDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  confirmName!: string;
}
