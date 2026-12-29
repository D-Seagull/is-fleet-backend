/**
 * Minimal server-side i18n for user-facing text the backend generates:
 * push-notification titles/bodies and HTTP exception messages. Each
 * recipient's / requester's `User.language` picks the locale; unsupported
 * values (UZ/KZ/HI) and nulls fall back to UK — the source language the
 * strings were originally written in.
 *
 * Keys are flat dotted strings; `{{param}}` placeholders are interpolated.
 * Exception messages are thrown as the key (e.g.
 * `throw new NotFoundException('errors.tripNotFound')`); the global
 * AllExceptionsFilter translates them per request. A string that is not a
 * known key passes through unchanged, so non-keyed messages are safe.
 */
type Params = Record<string, string | number>;

const SUPPORTED = ['uk', 'en', 'pl', 'lt', 'ru'] as const;
type Locale = (typeof SUPPORTED)[number];

const messages: Record<Locale, Record<string, string>> = {
  uk: {
    'driverLocation.askTitle': 'Де ви зараз?',
    'driverLocation.askBody':
      'Менеджер просить надіслати ваше місцезнаходження. Натисніть, щоб поділитися.',
    // push
    'push.newMessage': 'Нове повідомлення',
    'push.newLoading': 'Нове завантаження',
    'push.tripAssigned': 'Призначено рейс',
    'push.managerChanged': 'Менеджер змінений',
    'push.newManager': 'Ваш новий менеджер: {{name}}',
    'push.noName': 'без імені',
    'push.truckAssignment': 'Призначення вантажівки',
    'push.assignedToTruck': 'Вас призначено на {{plate}}',
    'push.assignedTruck': 'Вам призначено вантажівку {{plate}}',
    'push.managerInfoTitle': 'Зміна менеджера',
    'push.managerAssignedTruckInfo':
      'Для вантажівки {{plate}} призначений менеджер {{name}}',
    'push.managerAssignedTripInfo':
      'Для рейсу {{title}} призначений менеджер {{name}}',
    'push.truckUnassignedTitle': 'Вантажівку {{plate}} відкріплено',
    'push.driverUnassignedBody': 'Вас більше не призначено на цю вантажівку',
    'push.tripUnassignedTitle': 'Рейс {{title}} відкріплено',
    'push.unassignedNewManager': 'новий менеджер {{manager}}',
    'push.tripStatusTitle': 'Статус рейсу',
    'push.tripStatusBody': '{{plate}} · {{title}}: {{status}}',
    'push.departTitle': 'Вирушаємо на завантаження?',
    'push.notDepartedTitle': 'Водій ще не виїхав',
    'push.notDepartedBody':
      '{{plate}} · {{title}}: виїзд не підтверджено після 3 нагадувань',
    'tripStatus.ASSIGNED': 'Призначено',
    'tripStatus.ACCEPTED': 'Прийнято',
    'tripStatus.ON_WAY': 'У дорозі',
    'tripStatus.ON_SITE': 'На завантаженні',
    'tripStatus.ON_SITE_UNLOADING': 'На розвантаженні',
    'tripStatus.LOADED': 'Завантажено',
    'tripStatus.DELIVERED': 'Доставлено',
    // errors — not found
    'errors.tripNotFound': 'Рейс не знайдений',
    'errors.tripDatesNotMovable': 'Ці дати рейсу вже не змістити',
    'errors.dayPlanSent': 'План уже надіслано водієві',
    'errors.documentNotFound': 'Документ не знайдений',
    'errors.fileMissing': 'Файл більше не доступний',
    'errors.groupNotFound': 'Група не знайдена',
    'errors.companyNotFound': 'Компанія не знайдена',
    'errors.cannotDeleteSelf': 'Не можна видалити власний акаунт',
    'errors.userIsSystem': 'Це системний акаунт — видалити не можна',
    'errors.userIsAdmin': 'Акаунт адміністратора видалити не можна',
    'errors.userHasLinks':
      'Не вдалося видалити: на людину ще посилаються інші записи',

    'errors.confirmNameMismatch': 'Назва не збігається — компанію не видалено',

    'errors.cannotDeleteOwnCompany': 'Не можна видалити власну компанію',

    'errors.companyMustBeDeactivated': 'Спершу деактивуйте компанію',

    'errors.companyHasSystemUser':
      'У компанії системний акаунт — видалити не можна',

    'errors.companyHasAdmin':
      'У компанії є акаунт адміністратора — видалити не можна',

    'errors.companyHasCrossLinks':
      'Компанія повʼязана з даними інших компаній — видалити не можна',
    'errors.userNotFound': 'Користувача не знайдено',
    'errors.accountDeleted': 'Акаунт видалено',
    'errors.lastAdminCannotDelete':
      'Ви єдиний адміністратор компанії — передайте права іншому перед видаленням',
    'errors.alarmNotFound': 'Будильник не знайдено',
    'errors.truckNotFound': 'Вантажівку не знайдено',
    'errors.noteNotFound': 'Нотатку не знайдено',
    'errors.managerNotFound': 'Менеджера не знайдено',
    'errors.draftNotFound': 'Чернетка не знайдена',
    'errors.announcementNotFound': 'Оголошення не знайдено',
    'errors.truckNotInGroup': 'Вантажівка не знайдена в групі',
    'errors.managerNotInGroup': 'Менеджер не знайдений в групі',
    'errors.noOwnerForDriverGroup':
      'Немає менеджера/тімліда, щоб створити групу водіїв',
    'errors.messageNotFound': 'Повідомлення не знайдене',
    'errors.driverNotFound': 'Водій не знайдений',
    'errors.sessionNotFound': 'Сесію не знайдено',
    'errors.noActiveSession': 'Немає активної чат-сесії для цього рейсу',
    // errors — forbidden / access
    'errors.editOwnAnnouncements': 'Можна редагувати тільки свої оголошення',
    'errors.onlyAdminDeactivate':
      'Лише адміністратор може деактивувати цього користувача',
    'errors.noPermissionDeactivate':
      'У вас немає дозволу деактивувати цього користувача',
    'errors.cannotDeleteDocument': 'Ви не можете видалити цей документ',
    'errors.onlyGroupMembersEdit': 'Лише учасники групи можуть редагувати її.',
    'errors.editOwnGroups': 'Можна редагувати тільки свої групи',
    'errors.onlyCreatorDeleteGroup':
      'Видаляти може тільки той, хто створив групу',
    'errors.notTrucksGroup':
      'Це група менеджерів — не можна додавати вантажівки',
    'errors.notManagersGroup':
      'Це група вантажівок — не можна додавати менеджерів',
    'errors.canAddManagersOnly':
      'Можна додавати тільки менеджерів або тімлідів',
    'errors.notGroupMember': 'Ви не є учасником цієї групи',
    'errors.cannotCreateAlarmForUser':
      'Не можна створити будильник для цього користувача',
    'errors.noAccessTrip': 'Немає доступу до цього рейсу',
    'errors.onlyCreatorEditAlarm':
      'Лише той, хто створив, може редагувати цей будильник',
    'errors.noAccessAlarm': 'Немає доступу до цього будильника',
    'errors.noAccessChatSession': 'Немає доступу до цієї чат-сесії',
    'errors.onlyDriverOrManagerChat':
      'Тільки поточний водій або менеджер можуть писати в цей чат',
    'errors.messageNotEmpty': 'Повідомлення не може бути порожнім',
    'errors.editOwnMessages': 'Ви можете редагувати лише свої повідомлення',
    'errors.cannotEditDeleted': 'Не можна редагувати видалене повідомлення',
    'errors.systemMessagesNotEditable': 'Системні повідомлення не редагуються',
    'errors.editWindowPassed': 'Час на редагування минув (15 хв)',
    'errors.cannotDeleteMessage': 'Ви не можете видалити це повідомлення',
    'errors.driverNotActive': 'Акаунт водія неактивний.',
    'errors.noLoginCodeRequest':
      "Водій зараз не просить код входу. Попросіть його натиснути «Попросити код у менеджера» в застосунку.",
    'contact.codeRequest.button':
      "Водій {{driver}} не може увійти й просить код входу. Відкрийте його картку → «Код входу» і продиктуйте код по телефону. Запит діє 15 хв.",
    'contact.codeRequest.email':
      "Водій {{driver}} не може увійти й просить код входу. Код надіслано вам на пошту — передайте його водієві по телефону.",
    'contact.loginCode.issued':
      "Ваш менеджер {{manager}} отримав код входу у ваш акаунт ({{time}}). Якщо ви його не просили — напишіть нам тут.",
    'contact.loginCode.used':
      "У ваш акаунт увійшли за кодом від менеджера {{manager}} ({{time}}). Якщо це були не ви — напишіть нам тут.",
    'contact.phoneChanged':
      "Менеджер {{manager}} змінив номер телефону вашого акаунта на {{phone}} ({{time}}). Тепер входьте з цим номером. Якщо це помилка — напишіть нам тут.",
    'errors.featureDisabled': 'Ця функція вимкнена.',
    'sms.otp': 'Ваш код IS Fleet: {{code}}',
    'errors.notAssignedManager':
      'Код входу може видати лише закріплений менеджер водія.',
    // errors — bad request / conflict / auth
    'errors.phoneFormat':
      'Номер має бути в міжнародному форматі, напр. +380501234567',
    'errors.userExists': 'Користувач з таким email або телефоном вже існує.',
    'errors.phoneUsedDriver':
      'Цей номер телефону вже використовує інший водій.',
    'errors.phoneUsedUser':
      'Цей номер уже використовується іншим користувачем.',
    'errors.scoreRange': 'Оцінка має бути від 1 до 5',
    'errors.companyExists': 'Компанія з такою назвою вже створена',
    'errors.noAccess': 'Немає доступу',
    'errors.wrongEmailOrPassword': 'Невірний email або пароль',
    'errors.invalidOrExpiredToken': 'Невірний або прострочений токен',
    'errors.loginOrPasswordWrong': 'Логін або пароль невірні',
    'errors.totpRequired': 'Потрібен код із застосунку',
    'errors.totpInvalid': 'Невірний код',
    'errors.totpAlreadyOn': 'Двофакторний захист уже увімкнено',
    'errors.totpNotSetUp': 'Спочатку почніть налаштування',
    'errors.invalidMonth': 'Невірний місяць',
    'errors.invalidPeriod': 'Невірний період',
    'errors.invalidToken': 'Невірний токен',
    'errors.codeInvalidOrExpired': 'Код невірний або прострочений.',
    'errors.tooManyAttempts': 'Забагато спроб. Запросіть новий код.',
    'errors.pleaseWaitCode': 'Зачекайте перед запитом нового коду.',
    'errors.linkInvalidOrExpired': 'Посилання недійсне або застаріле',
    'errors.currentPasswordWrong': 'Поточний пароль невірний',
    'errors.newPasswordSame': 'Новий пароль має відрізнятися від поточного',
    'errors.userGoneOrDeactivated':
      'Користувача більше не існує або він деактивований',
    'errors.unsupportedEmoji': 'Емодзі не підтримується',
    'errors.recordExists': 'Такий запис вже існує',
    'errors.recordNotFound': 'Запис не знайдений',
    'errors.cannotDeleteTrip':
      'Видалити рейс може лише менеджер цієї вантажівки або тімлід',
    'errors.tripDeleted': 'Рейс видалено — він доступний лише для читання',
    'errors.truckHasNoDriver': 'На цій вантажівці немає водія',
    'errors.targetTruckBusy': 'На цій вантажівці вже є активний рейс',
    'errors.reassignTruckInvalid': 'Некоректна третя вантажівка для переназначення',
    'errors.reassignTruckBusy': 'На третій вантажівці вже є активний рейс',
    'errors.truckPlateExists': 'Вантажівка з таким номером уже існує',
    'errors.userNameExists':
      'Користувач з таким імʼям і прізвищем уже є в компанії',
    'errors.userNameExistsInactive':
      'Користувач з таким імʼям і прізвищем уже є в компанії, але деактивований — активуйте його',
    'errors.companyDeactivated':
      'Компанію деактивовано — зміни тимчасово недоступні',
    'errors.driverExistsElsewhere':
      'Цей водій вже зареєстрований в іншій компанії',
    'errors.fileTooLarge': 'Файл завеликий (до 20 МБ для документів, 10 МБ для зображень)',
    'errors.uploadTooLarge': 'Завеликий запит: забагато даних за один раз',
    'errors.tooManyFiles': 'Забагато файлів за один раз',
    'errors.fileTypeNotSupported': 'Цей тип файлу не підтримується',
    'errors.orderImportDisabled': 'Заповнення з заявки зараз вимкнене',
    'errors.orderEmpty': 'Додайте файл заявки або вставте її текст',
    'errors.orderParseFailed':
      'Не вдалося прочитати заявку. Заповніть рейс вручну',
    'errors.orderParseUnavailable':
      'Сервіс розпізнавання тимчасово недоступний. Спробуйте за хвилину',
    'errors.orderNotRecognised': 'Це не схоже на транспортну заявку',
    'errors.fileRequired': 'Файл не додано',
    'errors.aiDisabledForCompany': 'AI-функції для вашої компанії вимкнені',
    'errors.cannotManageUser': 'Ви можете змінювати лише користувачів нижчої ролі',
    'errors.transferInvalid': 'Посилання недійсне або застаріло',
    'sms.driverTransfer':
      'IS Fleet: компанія «{{company}}» хоче додати вас як водія. Підтвердіть або відхиліть: {{link}}',
  },
  en: {
    'driverLocation.askTitle': 'Where are you now?',
    'driverLocation.askBody':
      'Your manager asks for your location. Tap to share it.',
    'push.newMessage': 'New message',
    'push.newLoading': 'New loading',
    'push.tripAssigned': 'Trip assigned',
    'push.managerChanged': 'Manager changed',
    'push.newManager': 'Your new manager: {{name}}',
    'push.noName': 'no name',
    'push.truckAssignment': 'Truck assignment',
    'push.assignedToTruck': "You've been assigned to {{plate}}",
    'push.assignedTruck': "You've been assigned truck {{plate}}",
    'push.managerInfoTitle': 'Manager change',
    'push.managerAssignedTruckInfo':
      'Manager {{name}} assigned to truck {{plate}}',
    'push.managerAssignedTripInfo':
      'Manager {{name}} assigned to trip {{title}}',
    'push.truckUnassignedTitle': 'Truck {{plate}} unassigned',
    'push.driverUnassignedBody': 'You are no longer assigned to this truck',
    'push.tripUnassignedTitle': 'Trip {{title}} unassigned',
    'push.unassignedNewManager': 'new manager {{manager}}',
    'push.tripStatusTitle': 'Trip status',
    'push.tripStatusBody': '{{plate}} · {{title}}: {{status}}',
    'push.departTitle': 'Heading to loading?',
    'push.notDepartedTitle': 'Driver has not set off yet',
    'push.notDepartedBody':
      '{{plate}} · {{title}}: departure not confirmed after 3 reminders',
    'tripStatus.ASSIGNED': 'Assigned',
    'tripStatus.ACCEPTED': 'Accepted',
    'tripStatus.ON_WAY': 'On Way',
    'tripStatus.ON_SITE': 'At loading',
    'tripStatus.ON_SITE_UNLOADING': 'At unloading',
    'tripStatus.LOADED': 'Loaded',
    'tripStatus.DELIVERED': 'Delivered',
    'errors.tripNotFound': 'Trip not found',
    'errors.tripDatesNotMovable': 'These trip dates can no longer be moved',
    'errors.dayPlanSent': 'The plan has already been sent to the driver',
    'errors.documentNotFound': 'Document not found',
    'errors.fileMissing': 'The file is no longer available',
    'errors.groupNotFound': 'Group not found',
    'errors.companyNotFound': 'Company not found',
    'errors.cannotDeleteSelf': 'You can’t delete your own account',
    'errors.userIsSystem': 'This is the system account — it can’t be deleted',
    'errors.userIsAdmin': 'An administrator account can’t be deleted',
    'errors.userHasLinks':
      'Could not delete: other records still point at this person',

    'errors.confirmNameMismatch':
      'The name does not match — the company was not deleted',

    'errors.cannotDeleteOwnCompany': 'You can’t delete your own company',

    'errors.companyMustBeDeactivated': 'Deactivate the company first',

    'errors.companyHasSystemUser':
      'The company holds the system account — it can’t be deleted',

    'errors.companyHasAdmin':
      'The company has an administrator account — it can’t be deleted',

    'errors.companyHasCrossLinks':
      'The company is linked to other companies’ data — it can’t be deleted',
    'errors.userNotFound': 'User not found',
    'errors.accountDeleted': 'Account has been deleted',
    'errors.lastAdminCannotDelete':
      'You are the only administrator of this company — hand the role over before deleting',
    'errors.alarmNotFound': 'Alarm not found',
    'errors.truckNotFound': 'Truck not found',
    'errors.noteNotFound': 'Note not found',
    'errors.managerNotFound': 'Manager not found',
    'errors.draftNotFound': 'Draft not found',
    'errors.announcementNotFound': 'Announcement not found',
    'errors.truckNotInGroup': 'Truck not found in the group',
    'errors.managerNotInGroup': 'Manager not found in the group',
    'errors.noOwnerForDriverGroup':
      'No manager/teamlead to create a driver group',
    'errors.messageNotFound': 'Message not found',
    'errors.driverNotFound': 'Driver not found',
    'errors.sessionNotFound': 'Session not found',
    'errors.noActiveSession': 'No active chat session for this trip',
    'errors.editOwnAnnouncements': 'You can only edit your own announcements',
    'errors.onlyAdminDeactivate': 'Only an admin can deactivate this user',
    'errors.noPermissionDeactivate':
      'You do not have permission to deactivate this user',
    'errors.cannotDeleteDocument': "You can't delete this document",
    'errors.onlyGroupMembersEdit': 'Only group members can edit it.',
    'errors.editOwnGroups': 'You can only edit your own groups',
    'errors.onlyCreatorDeleteGroup': 'Only the creator can delete the group',
    'errors.notTrucksGroup': "This is a managers group — you can't add trucks",
    'errors.notManagersGroup':
      "This is a trucks group — you can't add managers",
    'errors.canAddManagersOnly': 'You can only add managers or teamleads',
    'errors.notGroupMember': "You're not a member of this group",
    'errors.cannotCreateAlarmForUser': 'Cannot create alarm for that user',
    'errors.noAccessTrip': 'No access to this trip',
    'errors.onlyCreatorEditAlarm': 'Only the creator can edit this alarm',
    'errors.noAccessAlarm': 'No access to this alarm',
    'errors.noAccessChatSession': 'No access to this chat session',
    'errors.onlyDriverOrManagerChat':
      'Only the current driver or manager can write in this chat',
    'errors.messageNotEmpty': "Message can't be empty",
    'errors.editOwnMessages': 'You can only edit your own messages',
    'errors.cannotEditDeleted': "Can't edit a deleted message",
    'errors.systemMessagesNotEditable': "System messages can't be edited",
    'errors.editWindowPassed': 'The edit window has passed (15 min)',
    'errors.cannotDeleteMessage': "You can't delete this message",
    'errors.driverNotActive': 'Driver account is not active.',
    'errors.noLoginCodeRequest':
      "The driver is not asking for a login code right now. Ask them to tap \"Ask my manager for a code\" in the app.",
    'contact.codeRequest.button':
      "Driver {{driver}} cannot sign in and is asking for a login code. Open their card → \"Login code\" and read the code to them by phone. The request is valid for 15 min.",
    'contact.codeRequest.email':
      "Driver {{driver}} cannot sign in and is asking for a login code. The code was sent to your email — pass it to the driver by phone.",
    'contact.loginCode.issued':
      "Your manager {{manager}} received a sign-in code for your account ({{time}}). If you did not ask for it, write to us here.",
    'contact.loginCode.used':
      "Someone signed in to your account with a code from your manager {{manager}} ({{time}}). If it was not you, write to us here.",
    'contact.phoneChanged':
      "Manager {{manager}} changed your account phone number to {{phone}} ({{time}}). Sign in with this number from now on. If this is a mistake, write to us here.",
    'errors.featureDisabled': 'This feature is turned off.',
    'sms.otp': 'Your IS Fleet code: {{code}}',
    'errors.notAssignedManager':
      "Only the driver's assigned manager can issue a login code.",
    'errors.phoneFormat':
      'Phone must be in international format, e.g. +380501234567',
    'errors.userExists': 'A user with this email or phone already exists.',
    'errors.phoneUsedDriver':
      'This phone number is already used by another driver.',
    'errors.phoneUsedUser': 'This number is already used by another user.',
    'errors.scoreRange': 'Score must be between 1 and 5',
    'errors.companyExists': 'Company with this name already created',
    'errors.noAccess': 'No access',
    'errors.wrongEmailOrPassword': 'Wrong email or password',
    'errors.invalidOrExpiredToken': 'Invalid or expired token',
    'errors.loginOrPasswordWrong': 'Login or password is wrong',
    'errors.totpRequired': 'Code from your authenticator app required',
    'errors.totpInvalid': 'Wrong code',
    'errors.totpAlreadyOn': 'Two-factor is already on',
    'errors.totpNotSetUp': 'Start the setup first',
    'errors.invalidMonth': 'Invalid month',
    'errors.invalidPeriod': 'Invalid period',
    'errors.invalidToken': 'Invalid token',
    'errors.codeInvalidOrExpired': 'Code is invalid or expired.',
    'errors.tooManyAttempts': 'Too many attempts. Please request a new code.',
    'errors.pleaseWaitCode': 'Please wait before requesting another code.',
    'errors.linkInvalidOrExpired': 'The link is invalid or expired',
    'errors.currentPasswordWrong': 'The current password is wrong',
    'errors.newPasswordSame': 'The new password must differ from the current one',
    'errors.userGoneOrDeactivated': 'User no longer exists or is deactivated',
    'errors.unsupportedEmoji': 'Unsupported emoji',
    'errors.recordExists': 'This record already exists',
    'errors.recordNotFound': 'Record not found',
    'errors.cannotDeleteTrip':
      'Only the assigned manager of this truck or a teamlead can delete this trip',
    'errors.tripDeleted': 'This trip is deleted — it is read-only',
    'errors.truckHasNoDriver': 'This truck has no driver',
    'errors.targetTruckBusy': 'This truck already has an active trip',
    'errors.reassignTruckInvalid': 'Invalid third truck for reassignment',
    'errors.reassignTruckBusy': 'The third truck already has an active trip',
    'errors.truckPlateExists': 'A truck with this plate already exists',
    'errors.userNameExists':
      'A user with this first and last name already exists in the company',
    'errors.userNameExistsInactive':
      'A user with this first and last name already exists in the company but is deactivated — activate them instead',
    'errors.companyDeactivated':
      'Company is deactivated — changes are temporarily unavailable',
    'errors.driverExistsElsewhere':
      'This driver is already registered with another company',
    'errors.fileTooLarge': 'File too large (up to 20 MB for documents, 10 MB for images)',
    'errors.uploadTooLarge': 'Upload too large: too much data at once',
    'errors.tooManyFiles': 'Too many files at once',
    'errors.fileTypeNotSupported': 'This file type is not supported',
    'errors.orderImportDisabled':
      'Filling from an order is switched off right now',
    'errors.orderEmpty': 'Add the order file or paste its text',
    'errors.orderParseFailed':
      'Could not read the order. Please fill in the trip by hand',
    'errors.orderParseUnavailable':
      'The order reader is unavailable right now. Try again in a minute',
    'errors.orderNotRecognised': 'This does not look like a transport order',
    'errors.fileRequired': 'No file attached',
    'errors.aiDisabledForCompany': 'AI features are switched off for your company',
    'errors.cannotManageUser': 'You can only manage users with a lower role',
    'errors.transferInvalid': 'This link is invalid or has expired',
    'sms.driverTransfer':
      'IS Fleet: "{{company}}" wants to add you as a driver. Accept or decline: {{link}}',
  },
  pl: {
    'driverLocation.askTitle': 'Gdzie teraz jesteś?',
    'driverLocation.askBody':
      'Menedżer prosi o Twoją lokalizację. Dotknij, aby ją udostępnić.',
    'push.newMessage': 'Nowa wiadomość',
    'push.newLoading': 'Nowy załadunek',
    'push.tripAssigned': 'Przydzielono trasę',
    'push.managerChanged': 'Zmieniono menedżera',
    'push.newManager': 'Twój nowy menedżer: {{name}}',
    'push.noName': 'bez nazwy',
    'push.truckAssignment': 'Przydział ciężarówki',
    'push.assignedToTruck': 'Przydzielono cię do {{plate}}',
    'push.assignedTruck': 'Przydzielono ci ciężarówkę {{plate}}',
    'push.managerInfoTitle': 'Zmiana menedżera',
    'push.managerAssignedTruckInfo':
      'Menedżer {{name}} przydzielony do ciężarówki {{plate}}',
    'push.managerAssignedTripInfo':
      'Menedżer {{name}} przydzielony do trasy {{title}}',
    'push.truckUnassignedTitle': 'Odpięto ciężarówkę {{plate}}',
    'push.driverUnassignedBody': 'Nie jesteś już przypisany do tej ciężarówki',
    'push.tripUnassignedTitle': 'Odpięto trasę {{title}}',
    'push.unassignedNewManager': 'nowy menedżer {{manager}}',
    'push.tripStatusTitle': 'Status trasy',
    'push.tripStatusBody': '{{plate}} · {{title}}: {{status}}',
    'push.departTitle': 'Jedziemy na załadunek?',
    'push.notDepartedTitle': 'Kierowca jeszcze nie wyjechał',
    'push.notDepartedBody':
      '{{plate}} · {{title}}: wyjazd niepotwierdzony po 3 przypomnieniach',
    'tripStatus.ASSIGNED': 'Przypisany',
    'tripStatus.ACCEPTED': 'Zaakceptowany',
    'tripStatus.ON_WAY': 'W drodze',
    'tripStatus.ON_SITE': 'Na załadunku',
    'tripStatus.ON_SITE_UNLOADING': 'Na rozładunku',
    'tripStatus.LOADED': 'Załadowany',
    'tripStatus.DELIVERED': 'Dostarczony',
    'errors.tripNotFound': 'Nie znaleziono trasy',
    'errors.tripDatesNotMovable': 'Tych dat trasy nie można już przesunąć',
    'errors.dayPlanSent': 'Plan został już wysłany kierowcy',
    'errors.documentNotFound': 'Nie znaleziono dokumentu',
    'errors.fileMissing': 'Plik nie jest już dostępny',
    'errors.groupNotFound': 'Nie znaleziono grupy',
    'errors.companyNotFound': 'Nie znaleziono firmy',
    'errors.cannotDeleteSelf': 'Nie można usunąć własnego konta',
    'errors.userIsSystem': 'To konto systemowe — nie można go usunąć',
    'errors.userIsAdmin': 'Konta administratora nie można usunąć',
    'errors.userHasLinks':
      'Nie udało się usunąć: inne rekordy wciąż wskazują na tę osobę',

    'errors.confirmNameMismatch':
      'Nazwa się nie zgadza — firma nie została usunięta',

    'errors.cannotDeleteOwnCompany': 'Nie można usunąć własnej firmy',

    'errors.companyMustBeDeactivated': 'Najpierw dezaktywuj firmę',

    'errors.companyHasSystemUser':
      'Firma ma konto systemowe — nie można jej usunąć',

    'errors.companyHasAdmin':
      'Firma ma konto administratora — nie można jej usunąć',

    'errors.companyHasCrossLinks':
      'Firma jest powiązana z danymi innych firm — nie można jej usunąć',
    'errors.userNotFound': 'Nie znaleziono użytkownika',
    'errors.accountDeleted': 'Konto zostało usunięte',
    'errors.lastAdminCannotDelete':
      'Jesteś jedynym administratorem firmy — przekaż uprawnienia przed usunięciem',
    'errors.alarmNotFound': 'Nie znaleziono budzika',
    'errors.truckNotFound': 'Nie znaleziono ciężarówki',
    'errors.noteNotFound': 'Nie znaleziono notatki',
    'errors.managerNotFound': 'Nie znaleziono menedżera',
    'errors.draftNotFound': 'Nie znaleziono wersji roboczej',
    'errors.announcementNotFound': 'Nie znaleziono ogłoszenia',
    'errors.truckNotInGroup': 'Nie znaleziono ciężarówki w grupie',
    'errors.managerNotInGroup': 'Nie znaleziono menedżera w grupie',
    'errors.noOwnerForDriverGroup':
      'Brak menedżera/kierownika do utworzenia grupy kierowców',
    'errors.messageNotFound': 'Nie znaleziono wiadomości',
    'errors.driverNotFound': 'Nie znaleziono kierowcy',
    'errors.sessionNotFound': 'Nie znaleziono sesji',
    'errors.noActiveSession': 'Brak aktywnej sesji czatu dla tej trasy',
    'errors.editOwnAnnouncements': 'Możesz edytować tylko własne ogłoszenia',
    'errors.onlyAdminDeactivate':
      'Tylko administrator może dezaktywować tego użytkownika',
    'errors.noPermissionDeactivate':
      'Nie masz uprawnień do dezaktywacji tego użytkownika',
    'errors.cannotDeleteDocument': 'Nie możesz usunąć tego dokumentu',
    'errors.onlyGroupMembersEdit': 'Tylko członkowie grupy mogą ją edytować.',
    'errors.editOwnGroups': 'Możesz edytować tylko własne grupy',
    'errors.onlyCreatorDeleteGroup': 'Usunąć może tylko twórca grupy',
    'errors.notTrucksGroup':
      'To grupa menedżerów — nie można dodawać ciężarówek',
    'errors.notManagersGroup':
      'To grupa ciężarówek — nie można dodawać menedżerów',
    'errors.canAddManagersOnly':
      'Można dodawać tylko menedżerów lub kierowników',
    'errors.notGroupMember': 'Nie jesteś członkiem tej grupy',
    'errors.cannotCreateAlarmForUser':
      'Nie można utworzyć budzika dla tego użytkownika',
    'errors.noAccessTrip': 'Brak dostępu do tej trasy',
    'errors.onlyCreatorEditAlarm': 'Tylko twórca może edytować ten budzik',
    'errors.noAccessAlarm': 'Brak dostępu do tego budzika',
    'errors.noAccessChatSession': 'Brak dostępu do tej sesji czatu',
    'errors.onlyDriverOrManagerChat':
      'Tylko obecny kierowca lub menedżer może pisać na tym czacie',
    'errors.messageNotEmpty': 'Wiadomość nie może być pusta',
    'errors.editOwnMessages': 'Możesz edytować tylko własne wiadomości',
    'errors.cannotEditDeleted': 'Nie można edytować usuniętej wiadomości',
    'errors.systemMessagesNotEditable':
      'Wiadomości systemowe nie mogą być edytowane',
    'errors.editWindowPassed': 'Czas na edycję minął (15 min)',
    'errors.cannotDeleteMessage': 'Nie możesz usunąć tej wiadomości',
    'errors.driverNotActive': 'Konto kierowcy nie jest aktywne.',
    'errors.noLoginCodeRequest':
      "Kierowca nie prosi teraz o kod logowania. Poproś go, aby w aplikacji nacisnął „Poproś menedżera o kod”.",
    'contact.codeRequest.button':
      "Kierowca {{driver}} nie może się zalogować i prosi o kod logowania. Otwórz jego kartę → „Kod logowania” i podyktuj kod telefonicznie. Prośba jest ważna 15 min.",
    'contact.codeRequest.email':
      "Kierowca {{driver}} nie może się zalogować i prosi o kod logowania. Kod wysłano na Twój e-mail — przekaż go kierowcy telefonicznie.",
    'contact.loginCode.issued':
      "Twój menedżer {{manager}} otrzymał kod logowania do Twojego konta ({{time}}). Jeśli o niego nie prosiłeś — napisz do nas tutaj.",
    'contact.loginCode.used':
      "Ktoś zalogował się na Twoje konto kodem od menedżera {{manager}} ({{time}}). Jeśli to nie Ty — napisz do nas tutaj.",
    'contact.phoneChanged':
      "Menedżer {{manager}} zmienił numer telefonu Twojego konta na {{phone}} ({{time}}). Od teraz loguj się tym numerem. Jeśli to pomyłka — napisz do nas tutaj.",
    'errors.featureDisabled': 'Ta funkcja jest wyłączona.',
    'sms.otp': 'Twój kod IS Fleet: {{code}}',
    'errors.notAssignedManager':
      'Kod logowania może wydać tylko przypisany menedżer kierowcy.',
    'errors.phoneFormat':
      'Numer musi być w formacie międzynarodowym, np. +380501234567',
    'errors.userExists':
      'Użytkownik z tym e-mailem lub telefonem już istnieje.',
    'errors.phoneUsedDriver':
      'Ten numer telefonu jest już używany przez innego kierowcę.',
    'errors.phoneUsedUser':
      'Ten numer jest już używany przez innego użytkownika.',
    'errors.scoreRange': 'Ocena musi być od 1 do 5',
    'errors.companyExists': 'Firma o tej nazwie już istnieje',
    'errors.noAccess': 'Brak dostępu',
    'errors.wrongEmailOrPassword': 'Nieprawidłowy e-mail lub hasło',
    'errors.invalidOrExpiredToken': 'Nieprawidłowy lub wygasły token',
    'errors.loginOrPasswordWrong': 'Nieprawidłowy login lub hasło',
    'errors.totpRequired': 'Wymagany kod z aplikacji',
    'errors.totpInvalid': 'Nieprawidłowy kod',
    'errors.totpAlreadyOn': 'Uwierzytelnianie dwuskładnikowe jest już włączone',
    'errors.totpNotSetUp': 'Najpierw rozpocznij konfigurację',
    'errors.invalidMonth': 'Nieprawidłowy miesiąc',
    'errors.invalidPeriod': 'Nieprawidłowy okres',
    'errors.invalidToken': 'Nieprawidłowy token',
    'errors.codeInvalidOrExpired': 'Kod jest nieprawidłowy lub wygasł.',
    'errors.tooManyAttempts': 'Zbyt wiele prób. Poproś o nowy kod.',
    'errors.pleaseWaitCode': 'Poczekaj przed prośbą o kolejny kod.',
    'errors.linkInvalidOrExpired': 'Link jest nieprawidłowy lub wygasł',
    'errors.currentPasswordWrong': 'Obecne hasło jest nieprawidłowe',
    'errors.newPasswordSame': 'Nowe hasło musi różnić się od obecnego',
    'errors.userGoneOrDeactivated':
      'Użytkownik już nie istnieje lub jest dezaktywowany',
    'errors.unsupportedEmoji': 'Nieobsługiwane emoji',
    'errors.recordExists': 'Taki rekord już istnieje',
    'errors.recordNotFound': 'Nie znaleziono rekordu',
    'errors.cannotDeleteTrip':
      'Trasę może usunąć tylko obecny menedżer tego pojazdu lub teamlead',
    'errors.tripDeleted': 'Trasa została usunięta — dostępna tylko do odczytu',
    'errors.truckHasNoDriver': 'Ten pojazd nie ma kierowcy',
    'errors.targetTruckBusy': 'Ten pojazd ma już aktywną trasę',
    'errors.reassignTruckInvalid': 'Nieprawidłowy trzeci pojazd do przeniesienia',
    'errors.reassignTruckBusy': 'Trzeci pojazd ma już aktywną trasę',
    'errors.truckPlateExists':
      'Pojazd o tym numerze rejestracyjnym już istnieje',
    'errors.userNameExists':
      'Użytkownik o tym imieniu i nazwisku już istnieje w firmie',
    'errors.userNameExistsInactive':
      'Użytkownik o tym imieniu i nazwisku już istnieje w firmie, ale jest dezaktywowany — aktywuj go',
    'errors.companyDeactivated':
      'Firma jest dezaktywowana — zmiany są tymczasowo niedostępne',
    'errors.driverExistsElsewhere':
      'Ten kierowca jest już zarejestrowany w innej firmie',
    'errors.fileTooLarge': 'Plik jest za duży (do 20 MB dla dokumentów, 10 MB dla zdjęć)',
    'errors.uploadTooLarge': 'Za dużo danych naraz',
    'errors.tooManyFiles': 'Za dużo plików naraz',
    'errors.fileTypeNotSupported': 'Ten typ pliku nie jest obsługiwany',
    'errors.orderImportDisabled':
      'Wypełnianie ze zlecenia jest teraz wyłączone',
    'errors.orderEmpty': 'Dodaj plik zlecenia lub wklej jego treść',
    'errors.orderParseFailed':
      'Nie udało się odczytać zlecenia. Wypełnij trasę ręcznie',
    'errors.orderParseUnavailable':
      'Odczyt zleceń jest chwilowo niedostępny. Spróbuj za minutę',
    'errors.orderNotRecognised': 'To nie wygląda na zlecenie transportowe',
    'errors.fileRequired': 'Nie dodano pliku',
    'errors.aiDisabledForCompany': 'Funkcje AI są wyłączone dla Twojej firmy',
    'errors.cannotManageUser': 'Możesz zarządzać tylko użytkownikami o niższej roli',
    'errors.transferInvalid': 'Link jest nieprawidłowy lub wygasł',
    'sms.driverTransfer':
      'IS Fleet: firma „{{company}}” chce dodać Cię jako kierowcę. Zaakceptuj lub odrzuć: {{link}}',
  },
  lt: {
    'driverLocation.askTitle': 'Kur dabar esate?',
    'driverLocation.askBody':
      'Vadybininkas prašo jūsų buvimo vietos. Palieskite, kad pasidalytumėte.',
    'push.newMessage': 'Nauja žinutė',
    'push.newLoading': 'Naujas pakrovimas',
    'push.tripAssigned': 'Priskirtas reisas',
    'push.managerChanged': 'Vadovas pakeistas',
    'push.newManager': 'Jūsų naujas vadovas: {{name}}',
    'push.noName': 'be vardo',
    'push.truckAssignment': 'Vilkiko priskyrimas',
    'push.assignedToTruck': 'Jūs priskirtas prie {{plate}}',
    'push.assignedTruck': 'Jums priskirtas vilkikas {{plate}}',
    'push.managerInfoTitle': 'Vadovo pakeitimas',
    'push.managerAssignedTruckInfo':
      'Vadovas {{name}} priskirtas vilkikui {{plate}}',
    'push.managerAssignedTripInfo':
      'Vadovas {{name}} priskirtas reisui {{title}}',
    'push.truckUnassignedTitle': 'Vilkikas {{plate}} atsietas',
    'push.driverUnassignedBody': 'Jūs nebesate priskirtas prie šio vilkiko',
    'push.tripUnassignedTitle': 'Reisas {{title}} atsietas',
    'push.unassignedNewManager': 'naujas vadovas {{manager}}',
    'push.tripStatusTitle': 'Reiso būsena',
    'push.tripStatusBody': '{{plate}} · {{title}}: {{status}}',
    'push.departTitle': 'Vykstame į pakrovimą?',
    'push.notDepartedTitle': 'Vairuotojas dar neišvyko',
    'push.notDepartedBody':
      '{{plate}} · {{title}}: išvykimas nepatvirtintas po 3 priminimų',
    'tripStatus.ASSIGNED': 'Priskirtas',
    'tripStatus.ACCEPTED': 'Priimtas',
    'tripStatus.ON_WAY': 'Kelyje',
    'tripStatus.ON_SITE': 'Pakrovime',
    'tripStatus.ON_SITE_UNLOADING': 'Iškrovime',
    'tripStatus.LOADED': 'Pakrautas',
    'tripStatus.DELIVERED': 'Pristatytas',
    'errors.tripNotFound': 'Reisas nerastas',
    'errors.tripDatesNotMovable': 'Šių reiso datų perkelti nebegalima',
    'errors.dayPlanSent': 'Planas jau išsiųstas vairuotojui',
    'errors.documentNotFound': 'Dokumentas nerastas',
    'errors.fileMissing': 'Failas nebepasiekiamas',
    'errors.groupNotFound': 'Grupė nerasta',
    'errors.companyNotFound': 'Įmonė nerasta',
    'errors.cannotDeleteSelf': 'Negalima ištrinti savo paskyros',
    'errors.userIsSystem': 'Tai sisteminė paskyra — ištrinti negalima',
    'errors.userIsAdmin': 'Administratoriaus paskyros ištrinti negalima',
    'errors.userHasLinks':
      'Nepavyko ištrinti: į šį žmogų vis dar nurodo kiti įrašai',

    'errors.confirmNameMismatch': 'Pavadinimas nesutampa — įmonė neištrinta',

    'errors.cannotDeleteOwnCompany': 'Negalima ištrinti savo įmonės',

    'errors.companyMustBeDeactivated': 'Pirmiausia deaktyvuokite įmonę',

    'errors.companyHasSystemUser':
      'Įmonėje yra sisteminė paskyra — ištrinti negalima',

    'errors.companyHasAdmin':
      'Įmonėje yra administratoriaus paskyra — ištrinti negalima',

    'errors.companyHasCrossLinks':
      'Įmonė susieta su kitų įmonių duomenimis — ištrinti negalima',
    'errors.userNotFound': 'Vartotojas nerastas',
    'errors.accountDeleted': 'Paskyra ištrinta',
    'errors.lastAdminCannotDelete':
      'Esate vienintelis įmonės administratorius — prieš ištrindami perduokite teises kitam',
    'errors.alarmNotFound': 'Žadintuvas nerastas',
    'errors.truckNotFound': 'Vilkikas nerastas',
    'errors.noteNotFound': 'Užrašas nerastas',
    'errors.managerNotFound': 'Vadovas nerastas',
    'errors.draftNotFound': 'Juodraštis nerastas',
    'errors.announcementNotFound': 'Skelbimas nerastas',
    'errors.truckNotInGroup': 'Vilkikas grupėje nerastas',
    'errors.managerNotInGroup': 'Vadovas grupėje nerastas',
    'errors.noOwnerForDriverGroup':
      'Nėra vadovo/komandos vadovo vairuotojų grupei sukurti',
    'errors.messageNotFound': 'Žinutė nerasta',
    'errors.driverNotFound': 'Vairuotojas nerastas',
    'errors.sessionNotFound': 'Sesija nerasta',
    'errors.noActiveSession': 'Šiam reisui nėra aktyvios pokalbių sesijos',
    'errors.editOwnAnnouncements': 'Galite redaguoti tik savo skelbimus',
    'errors.onlyAdminDeactivate':
      'Tik administratorius gali deaktyvuoti šį vartotoją',
    'errors.noPermissionDeactivate':
      'Neturite teisės deaktyvuoti šio vartotojo',
    'errors.cannotDeleteDocument': 'Negalite ištrinti šio dokumento',
    'errors.onlyGroupMembersEdit': 'Redaguoti gali tik grupės nariai.',
    'errors.editOwnGroups': 'Galite redaguoti tik savo grupes',
    'errors.onlyCreatorDeleteGroup': 'Ištrinti gali tik grupės kūrėjas',
    'errors.notTrucksGroup': 'Tai vadovų grupė — negalima pridėti vilkikų',
    'errors.notManagersGroup': 'Tai vilkikų grupė — negalima pridėti vadovų',
    'errors.canAddManagersOnly':
      'Galima pridėti tik vadovus arba komandos vadovus',
    'errors.notGroupMember': 'Nesate šios grupės narys',
    'errors.cannotCreateAlarmForUser':
      'Negalima sukurti žadintuvo šiam vartotojui',
    'errors.noAccessTrip': 'Nėra prieigos prie šio reiso',
    'errors.onlyCreatorEditAlarm': 'Tik kūrėjas gali redaguoti šį žadintuvą',
    'errors.noAccessAlarm': 'Nėra prieigos prie šio žadintuvo',
    'errors.noAccessChatSession': 'Nėra prieigos prie šios pokalbių sesijos',
    'errors.onlyDriverOrManagerChat':
      'Šiame pokalbyje rašyti gali tik dabartinis vairuotojas arba vadovas',
    'errors.messageNotEmpty': 'Žinutė negali būti tuščia',
    'errors.editOwnMessages': 'Galite redaguoti tik savo žinutes',
    'errors.cannotEditDeleted': 'Negalima redaguoti ištrintos žinutės',
    'errors.systemMessagesNotEditable': 'Sisteminių žinučių redaguoti negalima',
    'errors.editWindowPassed': 'Redagavimo laikas baigėsi (15 min)',
    'errors.cannotDeleteMessage': 'Negalite ištrinti šios žinutės',
    'errors.driverNotActive': 'Vairuotojo paskyra neaktyvi.',
    'errors.noLoginCodeRequest':
      "Vairuotojas dabar neprašo prisijungimo kodo. Paprašykite jo programėlėje paspausti „Paprašyti kodo iš vadybininko“.",
    'contact.codeRequest.button':
      "Vairuotojas {{driver}} negali prisijungti ir prašo prisijungimo kodo. Atidarykite jo kortelę → „Prisijungimo kodas“ ir padiktuokite kodą telefonu. Prašymas galioja 15 min.",
    'contact.codeRequest.email':
      "Vairuotojas {{driver}} negali prisijungti ir prašo prisijungimo kodo. Kodas išsiųstas jums el. paštu — perduokite jį vairuotojui telefonu.",
    'contact.loginCode.issued':
      "Jūsų vadybininkas {{manager}} gavo prisijungimo prie jūsų paskyros kodą ({{time}}). Jei jo neprašėte — parašykite mums čia.",
    'contact.loginCode.used':
      "Kažkas prisijungė prie jūsų paskyros vadybininko {{manager}} kodu ({{time}}). Jei tai ne jūs — parašykite mums čia.",
    'contact.phoneChanged':
      "Vadybininkas {{manager}} pakeitė jūsų paskyros telefono numerį į {{phone}} ({{time}}). Nuo šiol junkitės šiuo numeriu. Jei tai klaida — parašykite mums čia.",
    'errors.featureDisabled': 'Ši funkcija išjungta.',
    'sms.otp': 'Jūsų IS Fleet kodas: {{code}}',
    'errors.notAssignedManager':
      'Prisijungimo kodą gali išduoti tik priskirtas vairuotojo vadybininkas.',
    'errors.phoneFormat':
      'Telefonas turi būti tarptautiniu formatu, pvz. +380501234567',
    'errors.userExists':
      'Vartotojas su šiuo el. paštu ar telefonu jau egzistuoja.',
    'errors.phoneUsedDriver':
      'Šį telefono numerį jau naudoja kitas vairuotojas.',
    'errors.phoneUsedUser': 'Šį numerį jau naudoja kitas vartotojas.',
    'errors.scoreRange': 'Įvertinimas turi būti nuo 1 iki 5',
    'errors.companyExists': 'Įmonė tokiu pavadinimu jau sukurta',
    'errors.noAccess': 'Nėra prieigos',
    'errors.wrongEmailOrPassword': 'Neteisingas el. paštas arba slaptažodis',
    'errors.invalidOrExpiredToken': 'Neteisingas arba pasibaigęs tokenas',
    'errors.loginOrPasswordWrong': 'Neteisingas prisijungimas arba slaptažodis',
    'errors.totpRequired': 'Reikia kodo iš programėlės',
    'errors.totpInvalid': 'Neteisingas kodas',
    'errors.totpAlreadyOn': 'Dviejų veiksnių apsauga jau įjungta',
    'errors.totpNotSetUp': 'Pirmiausia pradėkite nustatymą',
    'errors.invalidMonth': 'Neteisingas mėnuo',
    'errors.invalidPeriod': 'Neteisingas laikotarpis',
    'errors.invalidToken': 'Neteisingas tokenas',
    'errors.codeInvalidOrExpired': 'Kodas neteisingas arba pasibaigęs.',
    'errors.tooManyAttempts': 'Per daug bandymų. Užsisakykite naują kodą.',
    'errors.pleaseWaitCode': 'Palaukite prieš prašydami naujo kodo.',
    'errors.linkInvalidOrExpired': 'Nuoroda negalioja arba pasibaigusi',
    'errors.currentPasswordWrong': 'Dabartinis slaptažodis neteisingas',
    'errors.newPasswordSame': 'Naujas slaptažodis turi skirtis nuo dabartinio',
    'errors.userGoneOrDeactivated': 'Vartotojo nebėra arba jis deaktyvuotas',
    'errors.unsupportedEmoji': 'Nepalaikomas jaustukas',
    'errors.recordExists': 'Toks įrašas jau egzistuoja',
    'errors.recordNotFound': 'Įrašas nerastas',
    'errors.cannotDeleteTrip':
      'Reisą gali ištrinti tik dabartinis šios transporto priemonės vadybininkas arba komandos vadovas',
    'errors.tripDeleted': 'Reisas ištrintas — galima tik skaityti',
    'errors.truckHasNoDriver': 'Ši transporto priemonė neturi vairuotojo',
    'errors.targetTruckBusy': 'Ši transporto priemonė jau turi aktyvų reisą',
    'errors.reassignTruckInvalid': 'Netinkama trečia transporto priemonė perskyrimui',
    'errors.reassignTruckBusy': 'Trečia transporto priemonė jau turi aktyvų reisą',
    'errors.truckPlateExists': 'Transporto priemonė su šiuo numeriu jau yra',
    'errors.userNameExists':
      'Naudotojas su tokiu vardu ir pavarde įmonėje jau yra',
    'errors.userNameExistsInactive':
      'Naudotojas su tokiu vardu ir pavarde įmonėje jau yra, bet yra deaktyvuotas — aktyvuokite jį',
    'errors.companyDeactivated':
      'Įmonė deaktyvuota — pakeitimai laikinai negalimi',
    'errors.driverExistsElsewhere':
      'Šis vairuotojas jau užregistruotas kitoje įmonėje',
    'errors.fileTooLarge': 'Failas per didelis (iki 20 MB dokumentams, 10 MB nuotraukoms)',
    'errors.uploadTooLarge': 'Per daug duomenų vienu metu',
    'errors.tooManyFiles': 'Per daug failų vienu metu',
    'errors.fileTypeNotSupported': 'Šis failo tipas nepalaikomas',
    'errors.orderImportDisabled': 'Pildymas iš užsakymo šiuo metu išjungtas',
    'errors.orderEmpty': 'Pridėkite užsakymo failą arba įklijuokite jo tekstą',
    'errors.orderParseFailed':
      'Nepavyko perskaityti užsakymo. Užpildykite reisą rankiniu būdu',
    'errors.orderParseUnavailable':
      'Užsakymų skaitymas laikinai nepasiekiamas. Bandykite po minutės',
    'errors.orderNotRecognised': 'Tai nepanašu į transporto užsakymą',
    'errors.fileRequired': 'Failas nepridėtas',
    'errors.aiDisabledForCompany': 'Jūsų įmonei DI funkcijos išjungtos',
    'errors.cannotManageUser': 'Galite valdyti tik žemesnio vaidmens naudotojus',
    'errors.transferInvalid': 'Nuoroda neteisinga arba nebegalioja',
    'sms.driverTransfer':
      'IS Fleet: „{{company}}“ nori pridėti jus kaip vairuotoją. Patvirtinkite arba atmeskite: {{link}}',
  },
  ru: {
    'driverLocation.askTitle': 'Где вы сейчас?',
    'driverLocation.askBody':
      'Менеджер просит отправить ваше местоположение. Нажмите, чтобы поделиться.',
    'push.newMessage': 'Новое сообщение',
    'push.newLoading': 'Новая погрузка',
    'push.tripAssigned': 'Назначен рейс',
    'push.managerChanged': 'Менеджер изменён',
    'push.newManager': 'Ваш новый менеджер: {{name}}',
    'push.noName': 'без имени',
    'push.truckAssignment': 'Назначение грузовика',
    'push.assignedToTruck': 'Вас назначили на {{plate}}',
    'push.assignedTruck': 'Вам назначен грузовик {{plate}}',
    'push.managerInfoTitle': 'Смена менеджера',
    'push.managerAssignedTruckInfo':
      'Для грузовика {{plate}} назначен менеджер {{name}}',
    'push.managerAssignedTripInfo':
      'Для рейса {{title}} назначен менеджер {{name}}',
    'push.truckUnassignedTitle': 'Грузовик {{plate}} откреплён',
    'push.driverUnassignedBody': 'Вы больше не закреплены за этой машиной',
    'push.tripUnassignedTitle': 'Рейс {{title}} откреплён',
    'push.unassignedNewManager': 'новый менеджер {{manager}}',
    'push.tripStatusTitle': 'Статус рейса',
    'push.tripStatusBody': '{{plate}} · {{title}}: {{status}}',
    'push.departTitle': 'Выезжаем на погрузку?',
    'push.notDepartedTitle': 'Водитель ещё не выехал',
    'push.notDepartedBody':
      '{{plate}} · {{title}}: выезд не подтверждён после 3 напоминаний',
    'tripStatus.ASSIGNED': 'Назначен',
    'tripStatus.ACCEPTED': 'Принят',
    'tripStatus.ON_WAY': 'В пути',
    'tripStatus.ON_SITE': 'На загрузке',
    'tripStatus.ON_SITE_UNLOADING': 'На разгрузке',
    'tripStatus.LOADED': 'Загружен',
    'tripStatus.DELIVERED': 'Доставлен',
    'errors.tripNotFound': 'Рейс не найден',
    'errors.tripDatesNotMovable': 'Эти даты рейса уже не сдвинуть',
    'errors.dayPlanSent': 'План уже отправлен водителю',
    'errors.documentNotFound': 'Документ не найден',
    'errors.fileMissing': 'Файл больше не доступен',
    'errors.groupNotFound': 'Группа не найдена',
    'errors.companyNotFound': 'Компания не найдена',
    'errors.cannotDeleteSelf': 'Нельзя удалить собственный аккаунт',
    'errors.userIsSystem': 'Это системный аккаунт — удалить нельзя',
    'errors.userIsAdmin': 'Аккаунт администратора удалить нельзя',
    'errors.userHasLinks':
      'Не удалось удалить: на человека ещё ссылаются другие записи',

    'errors.confirmNameMismatch': 'Название не совпадает — компания не удалена',

    'errors.cannotDeleteOwnCompany': 'Нельзя удалить собственную компанию',

    'errors.companyMustBeDeactivated': 'Сначала деактивируйте компанию',

    'errors.companyHasSystemUser':
      'В компании системный аккаунт — удалить нельзя',

    'errors.companyHasAdmin':
      'В компании есть аккаунт администратора — удалить нельзя',

    'errors.companyHasCrossLinks':
      'Компания связана с данными других компаний — удалить нельзя',
    'errors.userNotFound': 'Пользователь не найден',
    'errors.accountDeleted': 'Аккаунт удалён',
    'errors.lastAdminCannotDelete':
      'Вы единственный администратор компании — передайте права другому перед удалением',
    'errors.alarmNotFound': 'Будильник не найден',
    'errors.truckNotFound': 'Грузовик не найден',
    'errors.noteNotFound': 'Заметка не найдена',
    'errors.managerNotFound': 'Менеджер не найден',
    'errors.draftNotFound': 'Черновик не найден',
    'errors.announcementNotFound': 'Объявление не найдено',
    'errors.truckNotInGroup': 'Грузовик не найден в группе',
    'errors.managerNotInGroup': 'Менеджер не найден в группе',
    'errors.noOwnerForDriverGroup':
      'Нет менеджера/тимлида для создания группы водителей',
    'errors.messageNotFound': 'Сообщение не найдено',
    'errors.driverNotFound': 'Водитель не найден',
    'errors.sessionNotFound': 'Сессия не найдена',
    'errors.noActiveSession': 'Нет активной чат-сессии для этого рейса',
    'errors.editOwnAnnouncements': 'Можно редактировать только свои объявления',
    'errors.onlyAdminDeactivate':
      'Только администратор может деактивировать этого пользователя',
    'errors.noPermissionDeactivate':
      'У вас нет прав деактивировать этого пользователя',
    'errors.cannotDeleteDocument': 'Вы не можете удалить этот документ',
    'errors.onlyGroupMembersEdit':
      'Редактировать может только участник группы.',
    'errors.editOwnGroups': 'Можно редактировать только свои группы',
    'errors.onlyCreatorDeleteGroup': 'Удалить может только создатель группы',
    'errors.notTrucksGroup':
      'Это группа менеджеров — нельзя добавлять грузовики',
    'errors.notManagersGroup':
      'Это группа грузовиков — нельзя добавлять менеджеров',
    'errors.canAddManagersOnly':
      'Можно добавлять только менеджеров или тимлидов',
    'errors.notGroupMember': 'Вы не участник этой группы',
    'errors.cannotCreateAlarmForUser':
      'Нельзя создать будильник для этого пользователя',
    'errors.noAccessTrip': 'Нет доступа к этому рейсу',
    'errors.onlyCreatorEditAlarm':
      'Только создатель может редактировать этот будильник',
    'errors.noAccessAlarm': 'Нет доступа к этому будильнику',
    'errors.noAccessChatSession': 'Нет доступа к этой чат-сессии',
    'errors.onlyDriverOrManagerChat':
      'Только текущий водитель или менеджер могут писать в этот чат',
    'errors.messageNotEmpty': 'Сообщение не может быть пустым',
    'errors.editOwnMessages': 'Вы можете редактировать только свои сообщения',
    'errors.cannotEditDeleted': 'Нельзя редактировать удалённое сообщение',
    'errors.systemMessagesNotEditable': 'Системные сообщения не редактируются',
    'errors.editWindowPassed': 'Время на редактирование истекло (15 мин)',
    'errors.cannotDeleteMessage': 'Вы не можете удалить это сообщение',
    'errors.driverNotActive': 'Аккаунт водителя неактивен.',
    'errors.noLoginCodeRequest':
      "Водитель сейчас не просит код входа. Попросите его нажать «Попросить код у менеджера» в приложении.",
    'contact.codeRequest.button':
      "Водитель {{driver}} не может войти и просит код входа. Откройте его карточку → «Код входа» и продиктуйте код по телефону. Запрос действует 15 мин.",
    'contact.codeRequest.email':
      "Водитель {{driver}} не может войти и просит код входа. Код отправлен вам на почту — передайте его водителю по телефону.",
    'contact.loginCode.issued':
      "Ваш менеджер {{manager}} получил код входа в ваш аккаунт ({{time}}). Если вы его не просили — напишите нам здесь.",
    'contact.loginCode.used':
      "В ваш аккаунт вошли по коду от менеджера {{manager}} ({{time}}). Если это были не вы — напишите нам здесь.",
    'contact.phoneChanged':
      "Менеджер {{manager}} изменил номер телефона вашего аккаунта на {{phone}} ({{time}}). Теперь входите с этим номером. Если это ошибка — напишите нам здесь.",
    'errors.featureDisabled': 'Эта функция отключена.',
    'sms.otp': 'Ваш код IS Fleet: {{code}}',
    'errors.notAssignedManager':
      'Код входа может выдать только закреплённый менеджер водителя.',
    'errors.phoneFormat':
      'Номер должен быть в международном формате, напр. +380501234567',
    'errors.userExists':
      'Пользователь с таким email или телефоном уже существует.',
    'errors.phoneUsedDriver':
      'Этот номер телефона уже используется другим водителем.',
    'errors.phoneUsedUser': 'Этот номер уже используется другим пользователем.',
    'errors.scoreRange': 'Оценка должна быть от 1 до 5',
    'errors.companyExists': 'Компания с таким названием уже создана',
    'errors.noAccess': 'Нет доступа',
    'errors.wrongEmailOrPassword': 'Неверный email или пароль',
    'errors.invalidOrExpiredToken': 'Неверный или просроченный токен',
    'errors.loginOrPasswordWrong': 'Логин или пароль неверны',
    'errors.totpRequired': 'Нужен код из приложения',
    'errors.totpInvalid': 'Неверный код',
    'errors.totpAlreadyOn': 'Двухфакторная защита уже включена',
    'errors.totpNotSetUp': 'Сначала начните настройку',
    'errors.invalidMonth': 'Неверный месяц',
    'errors.invalidPeriod': 'Неверный период',
    'errors.invalidToken': 'Неверный токен',
    'errors.codeInvalidOrExpired': 'Код неверный или просрочен.',
    'errors.tooManyAttempts': 'Слишком много попыток. Запросите новый код.',
    'errors.pleaseWaitCode': 'Подождите перед запросом нового кода.',
    'errors.linkInvalidOrExpired': 'Ссылка недействительна или устарела',
    'errors.currentPasswordWrong': 'Текущий пароль неверный',
    'errors.newPasswordSame': 'Новый пароль должен отличаться от текущего',
    'errors.userGoneOrDeactivated':
      'Пользователь больше не существует или деактивирован',
    'errors.unsupportedEmoji': 'Эмодзи не поддерживается',
    'errors.recordExists': 'Такая запись уже существует',
    'errors.recordNotFound': 'Запись не найдена',
    'errors.cannotDeleteTrip':
      'Удалить рейс может только менеджер этой машины или тимлид',
    'errors.tripDeleted': 'Рейс удалён — доступен только для чтения',
    'errors.truckHasNoDriver': 'На этой машине нет водителя',
    'errors.targetTruckBusy': 'На этой машине уже есть активный рейс',
    'errors.reassignTruckInvalid': 'Некорректная третья машина для переназначения',
    'errors.reassignTruckBusy': 'На третьей машине уже есть активный рейс',
    'errors.truckPlateExists': 'Машина с таким номером уже существует',
    'errors.userNameExists':
      'Пользователь с таким именем и фамилией уже есть в компании',
    'errors.userNameExistsInactive':
      'Пользователь с таким именем и фамилией уже есть в компании, но деактивирован — активируйте его',
    'errors.companyDeactivated':
      'Компания деактивирована — изменения временно недоступны',
    'errors.driverExistsElsewhere':
      'Этот водитель уже зарегистрирован в другой компании',
    'errors.fileTooLarge': 'Файл слишком большой (до 20 МБ для документов, 10 МБ для изображений)',
    'errors.uploadTooLarge': 'Слишком большой запрос: слишком много данных за раз',
    'errors.tooManyFiles': 'Слишком много файлов за раз',
    'errors.fileTypeNotSupported': 'Этот тип файла не поддерживается',
    'errors.orderImportDisabled': 'Заполнение из заявки сейчас выключено',
    'errors.orderEmpty': 'Добавьте файл заявки или вставьте её текст',
    'errors.orderParseFailed':
      'Не удалось прочитать заявку. Заполните рейс вручную',
    'errors.orderParseUnavailable':
      'Распознавание заявок временно недоступно. Попробуйте через минуту',
    'errors.orderNotRecognised': 'Это не похоже на транспортную заявку',
    'errors.fileRequired': 'Файл не добавлен',
    'errors.aiDisabledForCompany': 'AI-функции для вашей компании отключены',
    'errors.cannotManageUser': 'Вы можете изменять только пользователей с более низкой ролью',
    'errors.transferInvalid': 'Ссылка недействительна или устарела',
    'sms.driverTransfer':
      'IS Fleet: компания «{{company}}» хочет добавить вас как водителя. Подтвердите или отклоните: {{link}}',
  },
};

function resolve(lang?: string | null): Locale {
  const l = (lang ?? '').toLowerCase();
  return (SUPPORTED as readonly string[]).includes(l) ? (l as Locale) : 'uk';
}

/** True if `key` is a known catalog key in any locale (dedup: check UK). */
export function isMessageKey(key: string): boolean {
  return Object.prototype.hasOwnProperty.call(messages.uk, key);
}

/** Translate `key` into the given language, interpolating `{{param}}` slots. */
export function t(
  lang: string | null | undefined,
  key: string,
  params?: Params,
): string {
  const locale = resolve(lang);
  const raw = messages[locale][key] ?? messages.uk[key] ?? key;
  if (!params) return raw;
  return raw.replace(/\{\{(\w+)\}\}/g, (_, k: string) =>
    params[k] === undefined ? `{{${k}}}` : String(params[k]),
  );
}
