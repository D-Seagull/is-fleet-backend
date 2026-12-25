import { ConfigService } from '@nestjs/config';
import { LANDING_LOCALES, landingLocale } from './landing-mail-copy';
import { MailService } from './mail.service';

const send = jest.fn().mockResolvedValue({ error: null });
jest.mock('resend', () => ({
  Resend: class {
    emails = { send: (...args: unknown[]) => send(...args) };
  },
}));

describe('Landing mails', () => {
  const mail = new MailService({
    get: () => undefined,
  } as unknown as ConfigService);
  const invite = (locale: (typeof LANDING_LOCALES)[number], over = {}) =>
    mail.sendTrialInvite({
      to: 'anna@acme.eu',
      name: 'Anna',
      companyName: 'Acme',
      inviteLink: 'https://app/register?token=t',
      trialDays: 30,
      locale,
      ...over,
    });

  beforeEach(() => send.mockClear());

  it.each(LANDING_LOCALES)('fills every placeholder in %s', async (locale) => {
    await invite(locale);
    await mail.sendTrialExistingAccount('a@b.eu', 'https://app/login', locale);
    await mail.sendDemoConfirmation('a@b.eu', 'Anna', locale);
    const mails = send.mock.calls.map(
      ([m]) => m as { subject: string; html: string },
    );
    for (const m of mails)
      expect(m.subject + m.html).not.toMatch(/\{\w+\}|undefined/);
    expect(mails[0].subject).toContain('Acme');
    expect(mails[0].html).toContain('Anna');
    expect(mails[0].html).toContain('30');
    expect(mails[0].html).toContain('https://app/register?token=t');
  });

  it('escapes what the visitor typed and leaves `$` alone', async () => {
    await invite('uk', {
      name: '<b>x</b>',
      companyName: 'A&B $& $1 {days}\nBcc: x',
    });
    const { subject, html } = send.mock.calls[0][0] as {
      subject: string;
      html: string;
    };
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).toContain('A&amp;B $&amp; $1 {days}');
    expect(subject).not.toContain('\n');
  });

  it('falls back to English for an unknown language', () => {
    expect([
      landingLocale('de'),
      landingLocale('xx'),
      landingLocale(undefined),
    ]).toEqual(['de', 'en', 'en']);
  });
});
