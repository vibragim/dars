import type { SiteSettings } from '@it/db';
import { pickText, type Locale } from '@it/shared';
import type { MailMessage } from './mailer';

/** Языки, на которых есть тексты писем и push. Остальные читают основной. */
export type MailLocale = Extract<Locale, 'ru' | 'ar'>;

/** Кто пишет и на каком языке: название сайта и приветствие из настроек. */
export type MailBrand = { locale: MailLocale; name: string; greeting: string | null };

/**
 * Язык писем и push человека. Выключенный на сайте язык заменяет основной язык
 * сайта. Чеченских текстов пока нет: как и на сайте, вместо них русские.
 */
export function mailLocale(locale: Locale, site: SiteSettings['site.locales']): MailLocale {
  const wanted = site.enabled.includes(locale) ? locale : site.default;
  return wanted === 'ar' ? 'ar' : 'ru';
}

export function mailBrand(
  settings: Pick<SiteSettings, 'site.name' | 'site.greeting' | 'site.locales'>,
  userLocale: Locale,
): MailBrand {
  const locale = mailLocale(userLocale, settings['site.locales']);
  const main = settings['site.locales'].default;
  return {
    locale,
    name: pickText(settings['site.name'], locale, main),
    greeting: pickText(settings['site.greeting'], locale, main) || null,
  };
}

/** Название внутри строки: «01 - …» или кириллица в арабской строке не меняют порядок слов. */
export const isolate = (text: string): string => `\u2068${text}\u2069`;

export type MailParams = {
  link?: string;
  minutes?: number;
  /** Код подтверждения почты. */
  code?: string;
  /** «Chrome, Windows» и «1 января 2027 г., 19:30 (Москва)». */
  device?: string;
  when?: string;
};

type Template = (p: MailParams) => {
  subject: string;
  body: string;
  /** Подпись под письмом; по умолчанию — «если вы не запрашивали…». */
  footer?: string;
};

const ru: Record<MailKind, Template> = {
  verify: ({ link, code }) => ({
    subject: code ? `${code} — код подтверждения` : 'Подтвердите email',
    body: code
      ? `Ваш код подтверждения: ${code}\n\nВведите его на странице регистрации. Код действует 15 минут. Никому его не сообщайте: мы никогда не спрашиваем код по телефону или в сообщениях.\n\nЕсли страница закрылась, откройте ссылку и введите пароль, который вы придумали (ссылка действует 24 часа):\n${link}`
      : `Чтобы закончить регистрацию, откройте ссылку и введите пароль, который вы придумали (ссылка действует 24 часа):\n${link}`,
  }),
  alreadyRegistered: ({ link }) => ({
    subject: 'Вы уже зарегистрированы',
    body: `Кто-то (возможно, вы) пытался зарегистрироваться с этим адресом, но аккаунт уже есть. Если забыли пароль, восстановите его:\n${link}`,
  }),
  reset: ({ link }) => ({
    subject: 'Сброс пароля',
    body: `Чтобы задать новый пароль, откройте ссылку (действует 1 час):\n${link}\n\nПосле смены пароля все входы на других устройствах завершатся.`,
  }),
  // Без текста вопроса и ответа и без номера: письмо читает и почтовый сервис,
  // а связь «человек → вопрос» не должна выходить за пределы сайта (ADR 0018).
  questionAnswered: ({ link }) => ({
    subject: 'Ответ на ваш вопрос',
    body: `Преподаватель ответил на ваш вопрос. Ответы — в разделе «Мои вопросы» (нужно войти на сайт):\n${link}`,
    footer: 'Письмо пришло, потому что вы попросили сообщить об ответе на свой вопрос.',
  }),
  locked: ({ minutes, link }) => ({
    subject: 'Вход временно заблокирован',
    body: `В ваш аккаунт было несколько неудачных попыток входа, поэтому вход приостановлен на ${minutes} мин. Если вам нужно войти сейчас, снимите паузу по ссылке (действует 1 час):\n${link}\n\nПароль при этом не меняется. Если это были не вы и пароль простой, смените его через «Забыли пароль?».`,
  }),
  newDevice: ({ device, when, link }) => ({
    subject: 'Вход с нового устройства',
    body: `В ваш аккаунт вошли с нового устройства.\n\nУстройство: ${device}\nКогда: ${when}\n\nЕсли это были вы, ничего делать не нужно. Если нет, сразу задайте новый пароль, и вход на всех устройствах завершится:\n${link}`,
    footer: 'Такое письмо приходит при каждом входе с незнакомого устройства.',
  }),
  passwordChanged: ({ when, link }) => ({
    subject: 'Пароль изменён',
    body: `Пароль от вашего аккаунта изменён: ${when}. На других устройствах нужно войти заново.\n\nЕсли пароль меняли не вы, сразу задайте новый:\n${link}`,
    footer: 'Такое письмо приходит при каждой смене пароля.',
  }),
};

// Черновой перевод: его должен вычитать носитель языка.
const ar: Record<MailKind, Template> = {
  verify: ({ link, code }) => ({
    subject: code ? `رمز التأكيد: ${code}` : 'تأكيد البريد الإلكتروني',
    body: code
      ? `رمز التأكيد: ${code}\n\nأدخله في صفحة التسجيل. الرمز صالح 15 دقيقة. لا تخبر به أحدًا: نحن لا نطلب الرمز أبدًا بالهاتف أو بالرسائل.\n\nإن أُغلقت الصفحة فافتح الرابط وأدخل كلمة المرور التي اخترتها (الرابط صالح 24 ساعة):\n${link}`
      : `لإكمال التسجيل افتح الرابط وأدخل كلمة المرور التي اخترتها (الرابط صالح 24 ساعة):\n${link}`,
  }),
  alreadyRegistered: ({ link }) => ({
    subject: 'لديك حساب بالفعل',
    body: `حاول شخص ما (ربما أنت) التسجيل بهذا العنوان، لكن الحساب موجود بالفعل. إن نسيت كلمة المرور فاستعدها من هنا:\n${link}`,
  }),
  reset: ({ link }) => ({
    subject: 'استعادة كلمة المرور',
    body: `لتعيين كلمة مرور جديدة افتح الرابط (صالح ساعة واحدة):\n${link}\n\nبعد تغيير كلمة المرور ستنتهي كل الجلسات على الأجهزة الأخرى.`,
  }),
  questionAnswered: ({ link }) => ({
    subject: 'إجابة عن سؤالك',
    body: `أجاب المعلّم عن سؤالك. تجد الإجابات في قسم «أسئلتي» (يلزم تسجيل الدخول):\n${link}`,
    footer: 'وصلتك هذه الرسالة لأنك طلبت إخبارك بالإجابة عن سؤالك.',
  }),
  locked: ({ minutes, link }) => ({
    subject: 'تم إيقاف الدخول مؤقتًا',
    body: `جرت عدة محاولات دخول غير ناجحة إلى حسابك، لذلك أُوقف الدخول مدة ${minutes} د. إن أردت الدخول الآن فألغِ الإيقاف من هذا الرابط (صالح ساعة واحدة):\n${link}\n\nلا تتغيّر كلمة المرور بذلك. إن لم تكن أنت من حاول وكانت كلمة المرور سهلة، فغيّرها عبر «نسيت كلمة المرور؟».`,
  }),
  newDevice: ({ device, when, link }) => ({
    subject: 'تسجيل دخول من جهاز جديد',
    body: `جرى الدخول إلى حسابك من جهاز جديد.\n\nالجهاز: ${isolate(device ?? '')}\nالوقت: ${when}\n\nإن كنت أنت فلا يلزمك شيء. وإن لم تكن أنت فاختر كلمة مرور جديدة فورًا، وسينتهي الدخول على كل الأجهزة:\n${link}`,
    footer: 'تصل هذه الرسالة عند كل دخول من جهاز غير معروف.',
  }),
  passwordChanged: ({ when, link }) => ({
    subject: 'تغيّرت كلمة المرور',
    body: `تغيّرت كلمة مرور حسابك: ${when}. يلزم تسجيل الدخول من جديد على الأجهزة الأخرى.\n\nإن لم تكن أنت من غيّرها فاختر كلمة مرور جديدة فورًا:\n${link}`,
    footer: 'تصل هذه الرسالة عند كل تغيير لكلمة المرور.',
  }),
};

const TEMPLATES: Record<MailLocale, Record<MailKind, Template>> = { ru, ar };

/** Слова вокруг текста письма. */
const FRAME = {
  ru: {
    hello: 'Здравствуйте!',
    sign: (name: string) => `— «${name}»`,
    ignore: 'Если вы не запрашивали это письмо, просто удалите его.',
    settings: 'Настроить или выключить:',
  },
  ar: {
    hello: 'السلام عليكم!',
    sign: (name: string) => `— «${isolate(name)}»`,
    ignore: 'إن لم تطلب هذه الرسالة فاحذفها ببساطة.',
    settings: 'للتعديل أو الإيقاف:',
  },
} as const;

export type MailKind =
  | 'verify'
  | 'alreadyRegistered'
  | 'reset'
  | 'locked'
  | 'questionAnswered'
  | 'newDevice'
  | 'passwordChanged';

export function renderMail(
  kind: MailKind,
  params: MailParams,
  brand: MailBrand,
): Omit<MailMessage, 'to'> {
  const { subject, body, footer } = TEMPLATES[brand.locale][kind](params);
  const frame = FRAME[brand.locale];
  return {
    subject,
    text: `${brand.greeting ?? frame.hello}\n\n${body}\n\n${frame.sign(brand.name)}\n${footer ?? frame.ignore}`,
  };
}

/**
 * Письма-уведомления (ADR 0020): запись «Новостей» и ежедневная сводка. Их
 * человек включил сам, поэтому в подписи — где их выключить; ссылка та же и в
 * заголовке List-Unsubscribe. Тексты — то, что и так видно на сайте всем.
 */
export type NoticeMail =
  | {
      kind: 'announcement';
      title: string;
      body: string;
      link: string | null;
      page: string;
      /** Не первое письмо об этой записи: после прошлого её изменили. */
      update?: boolean;
    }
  | {
      kind: 'live';
      title: string;
      body: string;
      /** «15 января, 19:30 (Москва)». */
      when: string;
      platform: string;
      link: string | null;
      page: string;
      /** Эфир уже идёт. */
      now: boolean;
      update?: boolean;
    }
  | {
      kind: 'digest';
      lessons: Array<{ title: string; collection: string; url: string }>;
      /** Сколько новых уроков не вошло в письмо. */
      more: number;
      quizzes: Array<{ title: string; url: string }>;
      site: string;
    };

type NoticeWords = {
  footer: Record<NoticeMail['kind'], string>;
  /** Повторное письмо о записи после правки: тема и первая строка говорят об этом. */
  updated: (title: string) => string;
  updatedPost: string;
  updatedLive: string;
  link: string;
  page: string;
  liveNow: string;
  when: string;
  where: string;
  liveLink: string;
  liveLinkLater: string;
  details: string;
  liveSubject: (title: string) => string;
  lesson: (title: string, collection: string) => string;
  more: (count: number) => string;
  lessons: string;
  reviewOne: string;
  reviewMany: string;
  newLesson: (title: string) => string;
  newLessons: string;
  both: string;
};

const NOTICE: Record<MailLocale, NoticeWords> = {
  ru: {
    footer: {
      announcement: 'Письмо пришло, потому что вы включили письма о новостях и эфирах.',
      live: 'Письмо пришло, потому что вы включили письма о новостях и эфирах.',
      digest: 'Письмо пришло, потому что вы включили письма о новых уроках и повторении тестов.',
    },
    updated: (title) => `Изменения: ${title}`,
    updatedPost: 'Изменения в записи:',
    updatedLive: 'Изменения в анонсе эфира:',
    link: 'Ссылка:',
    page: 'На сайте:',
    liveNow: 'Эфир уже идёт.',
    when: 'Когда:',
    where: 'Где:',
    liveLink: 'Ссылка на эфир:',
    liveLinkLater: 'Ссылка на эфир появится на сайте ближе к началу.',
    details: 'Подробнее на сайте:',
    liveSubject: (title) => (/^эфир/i.test(title) ? title : `Эфир: ${title}`),
    lesson: (title, collection) => `— ${title} (${collection})`,
    more: (count) => `И ещё ${count} — на сайте:`,
    lessons: 'Новые уроки в плейлистах, за которыми вы следите:',
    reviewOne: 'Пора повторить тест',
    reviewMany: 'Пора повторить тесты',
    newLesson: (title) => `Новый урок: ${title}`,
    newLessons: 'Новые уроки',
    both: 'Новые уроки и повторение тестов',
  },
  // Черновой перевод: его должен вычитать носитель языка.
  ar: {
    footer: {
      announcement: 'وصلتك هذه الرسالة لأنك فعّلت رسائل الأخبار والبث المباشر.',
      live: 'وصلتك هذه الرسالة لأنك فعّلت رسائل الأخبار والبث المباشر.',
      digest: 'وصلتك هذه الرسالة لأنك فعّلت رسائل الدروس الجديدة ومراجعة الاختبارات.',
    },
    updated: (title) => `تعديل: ${isolate(title)}`,
    updatedPost: 'تعديل في المنشور:',
    updatedLive: 'تعديل في موعد البث المباشر:',
    link: 'الرابط:',
    page: 'على الموقع:',
    liveNow: 'البث جارٍ الآن.',
    when: 'الموعد:',
    where: 'المكان:',
    liveLink: 'رابط البث:',
    liveLinkLater: 'سيظهر رابط البث على الموقع قُبيل البدء.',
    details: 'التفاصيل على الموقع:',
    liveSubject: (title) => `بث مباشر: ${isolate(title)}`,
    lesson: (title, collection) => `— ${isolate(title)} (${isolate(collection)})`,
    more: (count) => `دروس أخرى (${count}) على الموقع:`,
    lessons: 'دروس جديدة في قوائم التشغيل التي تتابعها:',
    reviewOne: 'حان وقت مراجعة الاختبار',
    reviewMany: 'حان وقت مراجعة الاختبارات',
    newLesson: (title) => `درس جديد: ${isolate(title)}`,
    newLessons: 'دروس جديدة',
    both: 'دروس جديدة ومراجعة الاختبارات',
  },
};

function noticeParts(n: NoticeMail, w: NoticeWords): { subject: string; body: string } {
  if (n.kind === 'announcement') {
    const lines = [...(n.update ? [w.updatedPost, ''] : []), n.title, '', n.body];
    if (n.link) lines.push('', `${w.link} ${n.link}`);
    lines.push('', `${w.page} ${n.page}`);
    return { subject: n.update ? w.updated(n.title) : n.title, body: lines.join('\n') };
  }
  if (n.kind === 'live') {
    const lines = [
      ...(n.update ? [w.updatedLive, ''] : []),
      n.title,
      n.now ? w.liveNow : `${w.when} ${n.when}`,
      `${w.where} ${n.platform}`,
      n.link ? `${w.liveLink} ${n.link}` : w.liveLinkLater,
    ];
    if (n.body) lines.push('', n.body);
    lines.push('', `${w.details} ${n.page}`);
    return {
      subject: n.update ? w.updated(n.title) : w.liveSubject(n.title),
      body: lines.join('\n'),
    };
  }
  const parts: string[] = [];
  if (n.lessons.length > 0) {
    const list = n.lessons.map((l) => `${w.lesson(l.title, l.collection)}\n  ${l.url}`);
    if (n.more > 0) list.push(`${w.more(n.more)} ${n.site}`);
    parts.push([w.lessons, ...list].join('\n'));
  }
  const review = n.quizzes.length === 1 ? w.reviewOne : w.reviewMany;
  if (n.quizzes.length > 0) {
    parts.push([`${review}:`, ...n.quizzes.map((q) => `— ${q.title}\n  ${q.url}`)].join('\n'));
  }
  const lessons = n.lessons.length + n.more;
  const subject =
    lessons > 0 && n.quizzes.length > 0
      ? w.both
      : lessons === 1
        ? w.newLesson(n.lessons[0]!.title)
        : lessons > 1
          ? w.newLessons
          : review;
  return { subject, body: parts.join('\n\n') };
}

export function renderNotice(
  notice: NoticeMail,
  brand: MailBrand,
  settingsUrl: string,
): Omit<MailMessage, 'to'> {
  const words = NOTICE[brand.locale];
  const frame = FRAME[brand.locale];
  const { subject, body } = noticeParts(notice, words);
  return {
    subject,
    text: `${brand.greeting ?? frame.hello}\n\n${body}\n\n${frame.sign(brand.name)}\n${words.footer[notice.kind]} ${frame.settings} ${settingsUrl}`,
    listUnsubscribe: settingsUrl,
  };
}
