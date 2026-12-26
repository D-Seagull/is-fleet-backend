import {
  ConflictException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from 'src/prisma/prisma.service';
import { landingLocale } from 'src/mail/landing-mail-copy';
import { MailService } from 'src/mail/mail.service';
import { TrialSignupDto } from './dto/trial-signup.dto';
import { DemoRequestDto } from './dto/demo-request.dto';
import { TRIAL_DAYS } from './trial.constants';

/** How long the self-serve invite link stays valid — same as an admin-created company. */
const INVITE_DAYS = 7;

const daysFromNow = (days: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
};

/**
 * Self-serve entry points from the public landing page.
 *
 * "Start free trial" reuses the admin flow without the admin: it creates the company with an
 * invite token and mails the register link to the address given. Clicking that link is what
 * proves the address, and the first person to register through it becomes the TEAMLEAD — exactly
 * as when an admin creates the company. The trial runs TRIAL_DAYS from here; TrialExpiryService
 * ends it.
 */
@Injectable()
export class SignupService {
  private readonly logger = new Logger(SignupService.name);

  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  async startTrial(dto: TrialSignupDto) {
    // A filled honeypot is a bot: answer like a success so it learns nothing.
    if (dto.website) return { ok: true };

    // Already has an account: don't create anything and don't say so in the response
    // (no account enumeration) — tell the owner of the address by mail instead.
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { id: true },
    });
    if (user) {
      await this.mail.sendTrialExistingAccount(
        dto.email,
        this.loginUrl(),
        landingLocale(dto.lang),
      );
      return { ok: true };
    }

    const taken = await this.prisma.company.findFirst({
      where: { name: { equals: dto.companyName, mode: 'insensitive' } },
      select: {
        id: true,
        inviteToken: true,
        inviteExpiry: true,
        inviteEmail: true,
        pilotEndsAt: true,
        billingStatus: true,
        isActive: true,
        _count: { select: { users: true } },
      },
    });
    // Same name again while nobody has signed up yet — a mistyped address or a lost mail: hand
    // out a fresh link instead of "already exists". Only for trials started here (they carry an
    // end date); a company the admin created can't be claimed by guessing its name.
    const unclaimed =
      taken &&
      taken._count.users === 0 &&
      taken.isActive &&
      taken.billingStatus === 'TRIAL' &&
      taken.pilotEndsAt !== null;
    if (taken && !unclaimed)
      throw new ConflictException('errors.companyExists');

    const trial = {
      inviteToken: randomUUID(),
      inviteExpiry: daysFromNow(INVITE_DAYS),
      inviteEmail: dto.email,
      pilotEndsAt: daysFromNow(TRIAL_DAYS),
    };
    const company = taken
      ? await this.prisma.company.update({
          where: { id: taken.id },
          data: trial,
        })
      : await this.prisma.company.create({
          data: { name: dto.companyName, billingStatus: 'TRIAL', ...trial },
        });

    try {
      await this.mail.sendTrialInvite({
        to: dto.email,
        name: dto.name,
        companyName: company.name,
        inviteLink: `${process.env.FRONTEND_URL}/register?token=${trial.inviteToken}`,
        trialDays: TRIAL_DAYS,
        locale: landingLocale(dto.lang),
      });
    } catch {
      // The new link never left: a new company goes away, an earlier one gets its old link back,
      // and the visitor can simply try again.
      if (taken) {
        const { inviteToken, inviteExpiry, inviteEmail, pilotEndsAt } = taken;
        await this.prisma.company.update({
          where: { id: taken.id },
          data: { inviteToken, inviteExpiry, inviteEmail, pilotEndsAt },
        });
      } else {
        await this.prisma.company.delete({ where: { id: company.id } });
      }
      throw new ServiceUnavailableException('errors.mailFailed');
    }

    await this.notifySales(
      taken ? 'Self-serve trial — new link sent' : 'New self-serve trial',
      {
        Company: dto.companyName,
        Name: dto.name,
        Email: dto.email,
        Trucks: dto.trucks,
        Language: dto.lang,
      },
      dto.email,
    );

    return { ok: true };
  }

  async requestDemo(dto: DemoRequestDto) {
    if (dto.website) return { ok: true };

    try {
      await this.mail.sendSalesNotification(
        `Demo request — ${dto.company}`,
        {
          Name: dto.name,
          Company: dto.company,
          Email: dto.email,
          Trucks: dto.trucks,
          Message: dto.message,
        },
        dto.email,
      );
    } catch {
      throw new ServiceUnavailableException('errors.mailFailed');
    }

    // The request already reached us; a failed confirmation must not turn it into an error.
    await this.mail
      .sendDemoConfirmation(dto.email, dto.name, landingLocale(dto.lang))
      .catch((e: Error) =>
        this.logger.warn(`Demo confirmation not sent: ${e.message}`),
      );

    return { ok: true };
  }

  private loginUrl() {
    return `${process.env.FRONTEND_URL}/login`;
  }

  /** Heads-up to the sales inbox; never fails the visitor's request. */
  private async notifySales(
    subject: string,
    fields: Record<string, string | undefined>,
    replyTo: string,
  ) {
    await this.mail
      .sendSalesNotification(subject, fields, replyTo)
      .catch((e: Error) =>
        this.logger.warn(`Sales notification not sent: ${e.message}`),
      );
  }
}
