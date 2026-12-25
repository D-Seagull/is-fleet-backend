/** Languages of the landing page; its forms send the one the visitor was reading. */
export const LANDING_LOCALES = ['en', 'uk', 'pl', 'lt', 'de', 'ru'] as const;
export type LandingLocale = (typeof LANDING_LOCALES)[number];

/** Anything we don't know (older landing, hand-made request) falls back to English. */
export const landingLocale = (lang: unknown): LandingLocale =>
  LANDING_LOCALES.find((l) => l === lang) ?? 'en';

interface LandingMailCopy {
  invite: {
    subject: string; // {company}
    hello: string; // {name}
    ready: string; // {company}
    open: string;
    next: string;
    trial: string; // {days}
    ignore: string;
  };
  existing: { subject: string; text: string; signIn: string; forgot: string };
  demo: { subject: string; hello: string; text: string; team: string };
}

/** Mails to people who filled in a landing form. Placeholders are escaped by MailService. */
export const LANDING_MAIL_COPY: Record<LandingLocale, LandingMailCopy> = {
  en: {
    invite: {
      subject: 'Your IS Fleet workspace for {company}',
      hello: 'Welcome to IS Fleet, {name}!',
      ready: 'Your workspace for {company} is ready.',
      open: 'Open this link to set your password and sign in. It is valid for 7 days:',
      next: "Once you're in, you can add your trucks, managers and drivers.",
      trial:
        'Your free trial runs for {days} days from today. After that the workspace becomes read-only until we agree on a plan; nothing is deleted.',
      ignore: "If you didn't ask for this, just ignore this email.",
    },
    existing: {
      subject: 'You already have an IS Fleet account',
      text: 'Someone (probably you) tried to start an IS Fleet trial with this email address, but it already belongs to an account.',
      signIn: 'Sign in here:',
      forgot:
        'Forgot your password? Use “Forgot password” on the sign-in page.',
    },
    demo: {
      subject: 'We got your IS Fleet demo request',
      hello: 'Hi {name},',
      text: "Thanks for your interest in IS Fleet. We'll get back to you shortly to set up a demo on your own routes.",
      team: 'The IS Fleet team',
    },
  },
  uk: {
    invite: {
      subject: 'Ваш робочий простір IS Fleet для {company}',
      hello: 'Вітаємо в IS Fleet, {name}!',
      ready: 'Робочий простір для {company} готовий.',
      open: 'Відкрийте це посилання, щоб установити пароль і ввійти. Воно дійсне 7 днів:',
      next: 'Після входу ви зможете додати вантажівки, менеджерів і водіїв.',
      trial:
        'Безкоштовний період триває {days} днів від сьогодні. Після цього робочий простір стане доступним лише для перегляду, доки ми не домовимося про тариф. Дані не видаляються.',
      ignore: 'Якщо ви цього не замовляли, просто проігноруйте цей лист.',
    },
    existing: {
      subject: 'У вас уже є акаунт IS Fleet',
      text: 'Хтось (імовірно, ви) спробував почати безкоштовний період IS Fleet із цією адресою, але вона вже належить наявному акаунту.',
      signIn: 'Увійти можна тут:',
      forgot:
        'Забули пароль? Скористайтеся відновленням пароля на сторінці входу.',
    },
    demo: {
      subject: 'Ми отримали ваш запит на демо IS Fleet',
      hello: 'Вітаємо, {name}!',
      text: 'Дякуємо за інтерес до IS Fleet. Незабаром ми напишемо вам, щоб домовитися про демо на ваших маршрутах.',
      team: 'Команда IS Fleet',
    },
  },
  pl: {
    invite: {
      subject: 'Twój obszar roboczy IS Fleet dla {company}',
      hello: 'Witamy w IS Fleet, {name}!',
      ready: 'Obszar roboczy dla {company} jest gotowy.',
      open: 'Otwórz ten link, aby ustawić hasło i się zalogować. Jest ważny przez 7 dni:',
      next: 'Po zalogowaniu możesz dodać ciężarówki, menedżerów i kierowców.',
      trial:
        'Darmowy okres próbny trwa {days} dni od dziś. Potem obszar roboczy będzie dostępny tylko do odczytu, dopóki nie uzgodnimy planu. Dane nie zostaną usunięte.',
      ignore: 'Jeśli to nie Ty, po prostu zignoruj tę wiadomość.',
    },
    existing: {
      subject: 'Masz już konto IS Fleet',
      text: 'Ktoś (prawdopodobnie Ty) próbował rozpocząć okres próbny IS Fleet z tym adresem e-mail, ale należy on już do istniejącego konta.',
      signIn: 'Zaloguj się tutaj:',
      forgot:
        'Nie pamiętasz hasła? Skorzystaj z odzyskiwania hasła na stronie logowania.',
    },
    demo: {
      subject: 'Mamy Twoje zgłoszenie demo IS Fleet',
      hello: 'Dzień dobry, {name}!',
      text: 'Dziękujemy za zainteresowanie IS Fleet. Wkrótce się odezwiemy, żeby umówić demo na Twoich trasach.',
      team: 'Zespół IS Fleet',
    },
  },
  lt: {
    invite: {
      subject: 'Jūsų „IS Fleet“ darbo erdvė įmonei {company}',
      hello: 'Sveiki atvykę į „IS Fleet“, {name}!',
      ready: 'Įmonės {company} darbo erdvė paruošta.',
      open: 'Atverkite šią nuorodą, nustatykite slaptažodį ir prisijunkite. Ji galioja 7 dienas:',
      next: 'Prisijungę galėsite pridėti vilkikus, vadybininkus ir vairuotojus.',
      trial:
        'Nemokamas bandomasis laikotarpis trunka {days} dienų nuo šiandien. Vėliau darbo erdvę bus galima tik peržiūrėti, kol susitarsime dėl plano. Duomenys neištrinami.',
      ignore: 'Jei to neprašėte, tiesiog nekreipkite dėmesio į šį laišką.',
    },
    existing: {
      subject: 'Jau turite „IS Fleet“ paskyrą',
      text: 'Kažkas (tikriausiai jūs) bandė pradėti „IS Fleet“ bandomąjį laikotarpį su šiuo el. pašto adresu, bet jis jau priklauso esamai paskyrai.',
      signIn: 'Prisijunkite čia:',
      forgot: 'Pamiršote slaptažodį? Atkurkite jį prisijungimo puslapyje.',
    },
    demo: {
      subject: 'Gavome jūsų „IS Fleet“ demonstracijos užklausą',
      hello: 'Sveiki, {name}!',
      text: 'Dėkojame, kad domitės „IS Fleet“. Netrukus susisieksime ir susitarsime dėl demonstracijos jūsų maršrutuose.',
      team: '„IS Fleet“ komanda',
    },
  },
  de: {
    invite: {
      subject: 'Ihr IS Fleet Arbeitsbereich für {company}',
      hello: 'Willkommen bei IS Fleet, {name}!',
      ready: 'Der Arbeitsbereich für {company} ist bereit.',
      open: 'Öffnen Sie diesen Link, um Ihr Passwort festzulegen und sich anzumelden. Er ist 7 Tage gültig:',
      next: 'Danach können Sie Ihre Lkw, Manager und Fahrer hinzufügen.',
      trial:
        'Ihr kostenloser Test läuft ab heute {days} Tage. Danach ist der Arbeitsbereich nur noch lesbar, bis wir einen Tarif vereinbart haben. Es wird nichts gelöscht.',
      ignore:
        'Falls Sie das nicht angefordert haben, ignorieren Sie diese E-Mail einfach.',
    },
    existing: {
      subject: 'Sie haben bereits ein IS Fleet Konto',
      text: 'Jemand (vermutlich Sie) wollte mit dieser E-Mail-Adresse einen IS Fleet Test starten, sie gehört aber bereits zu einem Konto.',
      signIn: 'Hier anmelden:',
      forgot: 'Passwort vergessen? Setzen Sie es auf der Anmeldeseite zurück.',
    },
    demo: {
      subject: 'Ihre IS Fleet Demo-Anfrage ist angekommen',
      hello: 'Guten Tag, {name},',
      text: 'vielen Dank für Ihr Interesse an IS Fleet. Wir melden uns in Kürze, um eine Demo auf Ihren eigenen Routen zu vereinbaren.',
      team: 'Ihr IS Fleet Team',
    },
  },
  ru: {
    invite: {
      subject: 'Ваше рабочее пространство IS Fleet для {company}',
      hello: 'Добро пожаловать в IS Fleet, {name}!',
      ready: 'Рабочее пространство для {company} готово.',
      open: 'Откройте эту ссылку, чтобы задать пароль и войти. Она действует 7 дней:',
      next: 'После входа вы сможете добавить грузовики, менеджеров и водителей.',
      trial:
        'Бесплатный период длится {days} дней с сегодняшнего дня. После этого рабочее пространство будет доступно только для просмотра, пока мы не договоримся о тарифе. Данные не удаляются.',
      ignore: 'Если вы этого не заказывали, просто проигнорируйте это письмо.',
    },
    existing: {
      subject: 'У вас уже есть аккаунт IS Fleet',
      text: 'Кто-то (вероятно, вы) попытался начать бесплатный период IS Fleet с этим адресом, но он уже принадлежит существующему аккаунту.',
      signIn: 'Войти можно здесь:',
      forgot:
        'Забыли пароль? Воспользуйтесь восстановлением пароля на странице входа.',
    },
    demo: {
      subject: 'Мы получили ваш запрос на демо IS Fleet',
      hello: 'Здравствуйте, {name}!',
      text: 'Спасибо за интерес к IS Fleet. Скоро мы напишем вам, чтобы договориться о демо на ваших маршрутах.',
      team: 'Команда IS Fleet',
    },
  },
};
