import { Module } from '@nestjs/common';
import { MailModule } from 'src/mail/mail.module';
import { MessagesModule } from 'src/messages/messages.module';
import { SignupController } from './signup.controller';
import { SignupService } from './signup.service';
import { TrialExpiryService } from './trial-expiry.service';

@Module({
  imports: [MailModule, MessagesModule],
  providers: [SignupService, TrialExpiryService],
  controllers: [SignupController],
})
export class SignupModule {}
