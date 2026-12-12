import { IsString, Length, Matches } from 'class-validator';
import { Transform } from 'class-transformer';
import { stripPhoneFormatting } from '../../common/utils/phone';

export class VerifyOtpDto {
  @Transform(stripPhoneFormatting)
  @IsString()
  @Matches(/^\+?\d{8,16}$/, {
    message: 'errors.phoneFormat',
  })
  phone: string;

  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'Code must be 6 digits' })
  code: string;
}
