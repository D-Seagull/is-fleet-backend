import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PASSWORD_MIN_LENGTH } from '../password-policy';

export class ChangePasswordDto {
  @IsString()
  @MaxLength(200)
  currentPassword: string;

  // bcrypt only reads the first 72 bytes — cap the input rather than
  // silently truncating it.
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  @MaxLength(72)
  newPassword: string;

  /** Mobile has no cookie: it sends its own refresh token so it stays signed in. */
  @IsOptional()
  @IsString()
  refreshToken?: string;
}
