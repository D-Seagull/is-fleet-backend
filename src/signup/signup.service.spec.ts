import { Test } from '@nestjs/testing';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { SignupService } from './signup.service';
import { PrismaService } from 'src/prisma/prisma.service';
import { MailService } from 'src/mail/mail.service';

describe('SignupService', () => {
  let service: SignupService;
  let prisma: {
    user: Record<string, jest.Mock>;
    company: Record<string, jest.Mock>;
  };
  let mail: Record<string, jest.Mock>;

  const trial = {
    companyName: 'Acme Haulage',
    name: 'Anna',
    email: 'anna@acme.eu',
  };
  /** A trial started on the landing page that nobody has signed up to yet. */
  const unclaimed = ({ users = 0, ...over }: Record<string, unknown> = {}) => ({
    id: 'c0',
    inviteToken: 'old-token',
    inviteExpiry: new Date('2027-01-01'),
    inviteEmail: 'typo@acme.eu',
    pilotEndsAt: new Date('2027-01-24'),
    billingStatus: 'TRIAL',
    isActive: true,
    _count: { users },
    ...over,
  });
  const demo = {
    name: 'Anna',
    company: 'Acme Haulage',
    email: 'anna@acme.eu',
    message: 'Hi',
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.FRONTEND_URL = 'https://app.isfleet.eu';

    prisma = {
      user: { findUnique: jest.fn().mockResolvedValue(null) },
      company: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest
          .fn()
          .mockImplementation(({ data }) => ({ id: 'c1', ...data })),
        update: jest.fn().mockImplementation(({ where }) => ({
          id: where.id,
          name: 'Acme Haulage',
        })),
        delete: jest.fn(),
      },
    };
    mail = {
      sendTrialInvite: jest.fn().mockResolvedValue(undefined),
      sendTrialExistingAccount: jest.fn().mockResolvedValue(undefined),
      sendSalesNotification: jest.fn().mockResolvedValue(undefined),
      sendDemoConfirmation: jest.fn().mockResolvedValue(undefined),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        SignupService,
        { provide: PrismaService, useValue: prisma },
        { provide: MailService, useValue: mail },
      ],
    }).compile();

    service = moduleRef.get(SignupService);
  });

  describe('startTrial', () => {
    it('creates the company with an invite token and mails the register link', async () => {
      await expect(service.startTrial(trial)).resolves.toEqual({ ok: true });

      const { data } = prisma.company.create.mock.calls[0][0];
      expect(data.name).toBe('Acme Haulage');
      expect(data.inviteToken).toEqual(expect.any(String));
      expect(data.inviteExpiry.getTime()).toBeGreaterThan(Date.now());
      expect(mail.sendTrialInvite).toHaveBeenCalledWith({
        to: 'anna@acme.eu',
        name: 'Anna',
        companyName: 'Acme Haulage',
        inviteLink: `https://app.isfleet.eu/register?token=${data.inviteToken}`,
        trialDays: 30,
        locale: 'en',
      });
      const days = (data.pilotEndsAt.getTime() - Date.now()) / 86_400_000;
      expect(data.billingStatus).toBe('TRIAL');
      expect(Math.round(days)).toBe(30);
      expect(mail.sendSalesNotification).toHaveBeenCalled();
    });

    it('ignores bots that fill the honeypot', async () => {
      await expect(
        service.startTrial({ ...trial, website: 'x' }),
      ).resolves.toEqual({ ok: true });
      expect(prisma.company.create).not.toHaveBeenCalled();
      expect(mail.sendTrialInvite).not.toHaveBeenCalled();
    });

    it('creates nothing for an existing account and only mails its owner', async () => {
      prisma.user.findUnique.mockResolvedValue({ id: 'u1' });
      await expect(service.startTrial(trial)).resolves.toEqual({ ok: true });
      expect(prisma.company.create).not.toHaveBeenCalled();
      expect(mail.sendTrialExistingAccount).toHaveBeenCalledWith(
        'anna@acme.eu',
        'https://app.isfleet.eu/login',
        'en',
      );
    });

    it('rejects a company name that is already taken', async () => {
      prisma.company.findFirst.mockResolvedValue(unclaimed({ users: 1 }));
      await expect(service.startTrial(trial)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.company.create).not.toHaveBeenCalled();
      expect(prisma.company.update).not.toHaveBeenCalled();
    });

    it('never hands out a link to a company the admin created or switched off', async () => {
      for (const other of [
        { pilotEndsAt: null },
        { isActive: false },
        { billingStatus: 'PILOT' },
      ]) {
        prisma.company.findFirst.mockResolvedValue(unclaimed(other));
        await expect(service.startTrial(trial)).rejects.toBeInstanceOf(
          ConflictException,
        );
      }
      expect(mail.sendTrialInvite).not.toHaveBeenCalled();
    });

    it('sends a fresh link when the trial was started but nobody signed up', async () => {
      prisma.company.findFirst.mockResolvedValue(unclaimed());
      await expect(
        service.startTrial({ ...trial, email: 'right@acme.eu' }),
      ).resolves.toEqual({ ok: true });

      expect(prisma.company.create).not.toHaveBeenCalled();
      const { where, data } = prisma.company.update.mock.calls[0][0];
      expect(where).toEqual({ id: 'c0' });
      expect(data.inviteToken).not.toBe('old-token');
      expect(data.inviteEmail).toBe('right@acme.eu');
      expect(mail.sendTrialInvite.mock.calls[0][0]).toMatchObject({
        to: 'right@acme.eu',
        inviteLink: `https://app.isfleet.eu/register?token=${data.inviteToken}`,
      });
    });

    it('gives the old link back when the fresh one could not be mailed', async () => {
      const company = unclaimed();
      prisma.company.findFirst.mockResolvedValue(company);
      mail.sendTrialInvite.mockRejectedValue(new Error('resend down'));
      await expect(service.startTrial(trial)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(prisma.company.delete).not.toHaveBeenCalled();
      expect(prisma.company.update).toHaveBeenLastCalledWith({
        where: { id: 'c0' },
        data: {
          inviteToken: 'old-token',
          inviteExpiry: company.inviteExpiry,
          inviteEmail: 'typo@acme.eu',
          pilotEndsAt: company.pilotEndsAt,
        },
      });
    });

    it('mails in the language of the page, English when it is unknown', async () => {
      await service.startTrial({ ...trial, lang: 'uk' });
      await service.startTrial({ ...trial, lang: 'xx' });
      expect(mail.sendTrialInvite.mock.calls.map(([o]) => o.locale)).toEqual([
        'uk',
        'en',
      ]);
    });

    it('rolls the company back when the invite mail fails', async () => {
      mail.sendTrialInvite.mockRejectedValue(new Error('resend down'));
      await expect(service.startTrial(trial)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(prisma.company.delete).toHaveBeenCalledWith({
        where: { id: 'c1' },
      });
    });

    it('still succeeds when only the sales notification fails', async () => {
      mail.sendSalesNotification.mockRejectedValue(new Error('resend down'));
      await expect(service.startTrial(trial)).resolves.toEqual({ ok: true });
      expect(prisma.company.delete).not.toHaveBeenCalled();
    });
  });

  describe('requestDemo', () => {
    it('forwards the request to sales with reply-to the visitor and confirms to them', async () => {
      await expect(service.requestDemo(demo)).resolves.toEqual({ ok: true });
      expect(mail.sendSalesNotification).toHaveBeenCalledWith(
        'Demo request — Acme Haulage',
        expect.objectContaining({ Email: 'anna@acme.eu', Message: 'Hi' }),
        'anna@acme.eu',
      );
      expect(mail.sendDemoConfirmation).toHaveBeenCalledWith(
        'anna@acme.eu',
        'Anna',
        'en',
      );
    });

    it('fails when the request cannot reach sales', async () => {
      mail.sendSalesNotification.mockRejectedValue(new Error('resend down'));
      await expect(service.requestDemo(demo)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('succeeds when only the confirmation fails', async () => {
      mail.sendDemoConfirmation.mockRejectedValue(new Error('resend down'));
      await expect(service.requestDemo(demo)).resolves.toEqual({ ok: true });
    });

    it('ignores bots that fill the honeypot', async () => {
      await expect(
        service.requestDemo({ ...demo, website: 'x' }),
      ).resolves.toEqual({ ok: true });
      expect(mail.sendSalesNotification).not.toHaveBeenCalled();
    });
  });
});
