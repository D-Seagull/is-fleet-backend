import { Module } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AdminController } from './admin.controller';
import { MailModule } from 'src/mail/mail.module';
import { MessagesModule } from 'src/messages/messages.module';
import { SupabaseStorageModule } from 'src/supabase-storage/supabase-storage.module';
import { CompanyPurgeService } from './company-purge.service';
import { UserPurgeService } from './user-purge.service';

@Module({
  imports: [MailModule, MessagesModule, SupabaseStorageModule],
  providers: [AdminService, CompanyPurgeService, UserPurgeService],
  controllers: [AdminController],
})
export class AdminModule {}
