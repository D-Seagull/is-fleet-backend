import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { loggerConfig } from './common/logging';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { THROTTLERS } from './common/throttle';
import { APP_GUARD } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { PrismaModule } from './prisma/prisma.module';
import { TrucksModule } from './trucks/trucks.module';
import { TripsModule } from './trips/trips.module';
import { OrderImportModule } from './order-import/order-import.module';
import { PlannerModule } from './planner/planner.module';
import { RoadPlacesModule } from './road-places/road-places.module';
import { DriverLocationModule } from './driver-location/driver-location.module';
import { DocumentsModule } from './documents/documents.module';
import { MessagesModule } from './messages/messages.module';
import { TranslationModule } from './translation/translation.module';
import { ScheduleModule } from '@nestjs/schedule';
import { AlarmsModule } from './alarms/alarms.module';
import { AnnouncementsModule } from './announcements/announcements.module';
import { MaintenanceModule } from './maintenance/maintenance.module';
import { GroupsModule } from './groups/groups.module';
import { MailModule } from './mail/mail.module';
import { CompaniesModule } from './companies/companies.module';
import { AdminModule } from './admin/admin.module';
import { DirectMessagesModule } from './direct-messages/direct-messages.module';
import { DirectMessageDocumentsModule } from './direct-message-documents/direct-message-documents.module';
import { GroupMessagesModule } from './group-messages/group-messages.module';
import { GroupMessageDocumentsModule } from './group-message-documents/group-message-documents.module';
import { ReactionsModule } from './reactions/reactions.module';
import { ChatModule } from './chat/chat.module';
import { BugReportsModule } from './bug-reports/bug-reports.module';
import { SignupModule } from './signup/signup.module';
import { AppSettingsModule } from './app-settings/app-settings.module';
import { HealthController } from './health/health.controller';
import { validateEnv } from './config/env.validation';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Refuse to boot on a missing / malformed variable. See config/env.validation.
      validate: validateEnv,
    }),
    // Structured request-scoped logging (JSON in prod, pretty in dev) with
    // per-request ids. See src/common/logging.ts.
    LoggerModule.forRoot(loggerConfig),
    // Rate limits: per user (300/min) + per IP backstop (3000/min), so many
    // devices behind one NAT don't throttle each other. See common/throttle.
    ThrottlerModule.forRoot(THROTTLERS),
    AuthModule,
    UsersModule,
    PrismaModule,
    TrucksModule,
    TripsModule,
    OrderImportModule,
    PlannerModule,
    RoadPlacesModule,
    DriverLocationModule,
    DocumentsModule,
    MessagesModule,
    TranslationModule,
    ScheduleModule.forRoot(),
    AlarmsModule,
    AnnouncementsModule,

    // Nightly purge of old OTP / token / transfer rows and old sign-in IPs.
    MaintenanceModule,
    GroupsModule,
    MailModule,
    CompaniesModule,
    AdminModule,
    DirectMessagesModule,
    DirectMessageDocumentsModule,
    GroupMessagesModule,
    GroupMessageDocumentsModule,
    ReactionsModule,
    ChatModule,
    BugReportsModule,
    SignupModule,
    AppSettingsModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
