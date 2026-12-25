import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { MessagesGateway } from 'src/messages/messages.gateway';
import { PrismaService } from 'src/prisma/prisma.service';

const DAY_MS = 24 * 3600 * 1000;

/**
 * Only trials that ended this recently are locked. A TRIAL company with a date long past was
 * left open on purpose (the admin sets dates by hand) and must not go dark by itself.
 */
const LOOKBACK_MS = 3 * DAY_MS;

/**
 * Ends the trial: a TRIAL company past `pilotEndsAt` is deactivated exactly as when the admin
 * does it — everything stays readable, writes are blocked, live sessions hear about it at once.
 * PILOT and PAYING companies are never touched. The admin extends a trial by moving the date.
 */
@Injectable()
export class TrialExpiryService {
  private readonly logger = new Logger(TrialExpiryService.name);

  constructor(
    private prisma: PrismaService,
    private gateway: MessagesGateway,
  ) {}

  @Cron('10 * * * *')
  hourly() {
    return this.lockExpired();
  }

  async lockExpired(now: Date = new Date()): Promise<number> {
    const ended = {
      billingStatus: 'TRIAL' as const,
      isActive: true,
      pilotEndsAt: { gte: new Date(now.getTime() - LOOKBACK_MS), lte: now },
      // Nobody signed up yet: nothing to lock, and the name must stay claimable (SignupService)
      users: { some: {} },
    };
    const companies = await this.prisma.company.findMany({
      where: ended,
      select: { id: true },
    });

    let locked = 0;
    for (const { id } of companies) {
      try {
        // Same conditions again: the admin may have extended or changed it meanwhile.
        const { count } = await this.prisma.company.updateMany({
          where: { id, ...ended },
          data: { isActive: false, billingStatus: 'DEACTIVATED' },
        });
        if (count === 0) continue;
        locked++;
        this.gateway.server
          .to(`company-${id}`)
          .emit('companyStatusChanged', { companyId: id, isActive: false });
      } catch (e) {
        this.logger.error(`Trial of company ${id} not ended: ${String(e)}`);
      }
    }
    if (locked) this.logger.log(`Trials ended: ${locked}`);
    return locked;
  }
}
