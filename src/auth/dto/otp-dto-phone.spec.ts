import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { RequestOtpDto } from './request-otp.dto';
import { VerifyOtpDto } from './verify-otp.dto';

// Same options as main.ts.
const pipe = new ValidationPipe({ whitelist: true, transform: true });
const run = (metatype: unknown, value: object) =>
  pipe.transform(value, { type: 'body', metatype: metatype as never });

describe('OTP DTOs — phone as people type it', () => {
  // App Store review typed the app's own placeholder format and got a 400.
  it.each([
    '+48 500 000 000',
    '+48-500-000-000',
    '+48 (500) 000.000',
    ' +48500000000 ',
    '+48+48500000000', // pasted over the prefilled "+48"
    '+48+48 500 000 000',
  ])(
    'request-otp accepts %p as +48500000000',
    async (phone) => {
      await expect(run(RequestOtpDto, { phone })).resolves.toMatchObject({
        phone: '+48500000000',
      });
    },
  );

  it('verify-otp accepts a spaced phone too', async () => {
    await expect(
      run(VerifyOtpDto, { phone: '+48 500 000 000', code: '123456' }),
    ).resolves.toMatchObject({ phone: '+48500000000', code: '123456' });
  });

  it('still rejects what is not a phone', async () => {
    await expect(run(RequestOtpDto, { phone: '+48 abc 000' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(run(RequestOtpDto, { phone: '123' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
