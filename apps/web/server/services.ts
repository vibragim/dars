import 'server-only';
import { createDb, type Database } from '@it/db';
import { createAttachments, type Attachments } from './attachments';
import {
  captchaKind,
  createBuiltinCaptcha,
  createSmartCaptchaVerifier,
  type BuiltinCaptcha,
} from './auth/captcha';
import { createEmailAuth, type EmailAuth } from './auth/email-auth';
import { createAccountDeletion, type AccountDeletion } from './auth/delete-account';
import { createOperator, type Operator } from './operator';
import { createSiteUpdates, type SiteUpdates } from './site-updates';
import { createMfa, type Mfa } from './auth/mfa';
import { createTrustedDevices, type TrustedDevices } from './auth/trusted-devices';
import { createLessonStats, type LessonStats } from './lesson-stats';
import { createLessonCover, type LessonCover } from './lesson-cover';
import { mailBrand, mailLocale } from './mail/templates';
import { formatLocale } from '@/i18n/messages';
import { longDate } from '@/lib/format';
import { timeIn, zoneName } from '@/lib/zone-time';
import { createLibrary, type Library } from './library';
import { createPlaylistEditor, type PlaylistEditor } from './playlist-editor';
import { createTrash, type Trash } from './trash';
import { createMediaUploads, type MediaUploads } from './media';
import { createS3Storage, type ObjectStorage } from './storage';
import { createStudio, type Studio } from './studio';
import { fetchPlaylist } from './youtube';
import { createLinkImport, type LinkImport } from './link-import';
import { resolveVideos } from './video-meta';
import { createSiteEditor, type SiteEditor } from './site-editor';
import { createYoutubeKey, type YoutubeKey } from './youtube-key';
import { createYoutubeSync, type YoutubeSync } from './youtube-sync';
import { createProgress, type ProgressService } from './progress';
import { authorPublicKey } from './question-crypto';
import { createQuestions, type Questions } from './questions';
import { createNews, type News } from './news';
import { createNewsPosts, type NewsPosts } from './news-posts';
import { createNotifications, type Notifications } from './notifications';
import { createPolls, type Polls } from './polls';
import { createQuizzes, type Quizzes } from './quizzes';
import { createOAuth, OAUTH_PROVIDERS, type OAuth, type OAuthProvider } from './auth/oauth';
import { createTelegramLink } from './auth/telegram-link';
import { env } from './env';
import { createSmtpMailer } from './mail/mailer';
import { getSite, getSiteText } from './site-config';

/** Корень композиции: один пул БД и сервисы на процесс (переживает HMR в dev). */
const globalForServices = globalThis as unknown as {
  __itDb?: Database;
  __itOperator?: Operator;
  __itSiteUpdates?: SiteUpdates;
  __itAccountDeletion?: AccountDeletion;
  __itEmailAuth?: EmailAuth;
  __itCaptcha?: BuiltinCaptcha;
  __itMfa?: Mfa;
  __itDevices?: TrustedDevices;
  __itOAuth?: OAuth;
  __itLibrary?: Library;
  __itProgress?: ProgressService;
  __itStorage?: ObjectStorage | null;
  __itUploads?: MediaUploads;
  __itStudio?: Studio;
  __itYoutubeSync?: YoutubeSync;
  __itLinkImport?: LinkImport;
  __itSiteEditor?: SiteEditor;
  __itYoutubeKey?: YoutubeKey;
  __itAttachments?: Attachments;
  __itPlaylists?: PlaylistEditor;
  __itLessonCover?: LessonCover;
  __itTrash?: Trash;
  __itStats?: LessonStats;
  __itQuestions?: Questions;
  __itPolls?: Polls;
  __itQuizzes?: Quizzes;
  __itNews?: News;
  __itNewsPosts?: NewsPosts;
  __itNotifications?: Notifications;
};

/** Данные роликов с площадок (YouTube — через API, если задан ключ). */
function resolveOnPlatforms() {
  return async (refs: Parameters<typeof resolveVideos>[0]) =>
    resolveVideos(refs, { fetch, youtubeApiKey: await youtubeKey().get() });
}

/** Ключ YouTube: из кабинета, а если его там нет — из .env. */
export function youtubeKey(): YoutubeKey {
  globalForServices.__itYoutubeKey ??= createYoutubeKey({
    db: db(),
    secret: env().AUTH_SECRET,
    envKey: env().YOUTUBE_API_KEY,
    fetch,
  });
  return globalForServices.__itYoutubeKey;
}

/** Настройки сайта из кабинета. */
export function siteEditor(): SiteEditor {
  globalForServices.__itSiteEditor ??= createSiteEditor(db());
  return globalForServices.__itSiteEditor;
}

/** Импорт по ссылкам на ролики YouTube, VK Видео и Rutube. */
export function linkImport(): LinkImport {
  globalForServices.__itLinkImport ??= createLinkImport({
    db: db(),
    resolve: resolveOnPlatforms(),
  });
  return globalForServices.__itLinkImport;
}

/** Автосинхронизация плейлистов YouTube (кабинет; сами проходы делает pnpm import:worker). */
export function youtubeSync(): YoutubeSync {
  globalForServices.__itYoutubeSync ??= createYoutubeSync({
    db: db(),
    fetchPlaylist: async (id, opts) =>
      fetchPlaylist(id, { fetch, apiKey: await youtubeKey().get(), ...opts }),
  });
  return globalForServices.__itYoutubeSync;
}

export function studio(): Studio {
  globalForServices.__itStudio ??= createStudio(db(), { resolve: resolveOnPlatforms() });
  return globalForServices.__itStudio;
}

/** Хранилище файлов; null, если S3 не настроен (разработка без сервисов). */
export function storage(): ObjectStorage | null {
  if (globalForServices.__itStorage === undefined) {
    const e = env();
    globalForServices.__itStorage =
      e.S3_ENDPOINT && e.S3_BUCKET && e.S3_ACCESS_KEY && e.S3_SECRET_KEY
        ? createS3Storage({
            endpoint: e.S3_ENDPOINT,
            region: e.S3_REGION,
            bucket: e.S3_BUCKET,
            accessKeyId: e.S3_ACCESS_KEY,
            secretAccessKey: e.S3_SECRET_KEY,
          })
        : null;
  }
  return globalForServices.__itStorage;
}

export function mediaUploads(): MediaUploads | null {
  const s = storage();
  if (!s) return null;
  globalForServices.__itUploads ??= createMediaUploads({ db: db(), storage: s });
  return globalForServices.__itUploads;
}

/** Материалы урока и плейлиста (PDF, Word). Без хранилища файлы при удалении остаются. */
export function attachments(): Attachments {
  globalForServices.__itAttachments ??= createAttachments(db(), storage());
  return globalForServices.__itAttachments;
}

/** Своя обложка урока. */
export function lessonCover(): LessonCover {
  return (globalForServices.__itLessonCover ??= createLessonCover(db(), storage()));
}

/** Страница плейлиста в кабинете: название, обложка, состав, порядок. */
export function playlistEditor(): PlaylistEditor {
  globalForServices.__itPlaylists ??= createPlaylistEditor(db(), storage());
  return globalForServices.__itPlaylists;
}

/** Сколько раз уроки начали и дослушали: числа без имён. */
export function lessonStats(): LessonStats {
  globalForServices.__itStats ??= createLessonStats(db(), {
    timeZone: async () => (await getSite())['site.time_zone'],
  });
  return globalForServices.__itStats;
}

/** Корзина: 30 дней до удаления насовсем. */
export function trash(): Trash {
  globalForServices.__itTrash ??= createTrash(db(), storage());
  return globalForServices.__itTrash;
}

/**
 * Вопросы преподавателю (ADR 0018). У сайта только открытый ключ конверта:
 * открыть связь «вопрос → автор» может лишь pnpm notify:worker.
 */
export function questions(): Questions {
  const e = env();
  globalForServices.__itQuestions ??= createQuestions({
    db: db(),
    authSecret: e.AUTH_SECRET,
    publicKey: e.QUESTION_AUTHOR_PUBLIC_KEY ? authorPublicKey(e.QUESTION_AUTHOR_PUBLIC_KEY) : null,
  });
  return globalForServices.__itQuestions;
}

/** Опросы (ADR 0019): метка голосующего выводится из AUTH_SECRET. */
export function polls(): Polls {
  globalForServices.__itPolls ??= createPolls({ db: db(), authSecret: env().AUTH_SECRET });
  return globalForServices.__itPolls;
}

/** Тесты знаний (ADR 0019). */
export function quizzes(): Quizzes {
  globalForServices.__itQuizzes ??= createQuizzes({ db: db() });
  return globalForServices.__itQuizzes;
}

/** Объявления и анонсы эфиров (ADR 0020). */
export function newsPosts(): NewsPosts {
  globalForServices.__itNewsPosts ??= createNewsPosts({ db: db() });
  return globalForServices.__itNewsPosts;
}

/** Свои уведомления слушателя: настройки, push в браузере, «Следить за плейлистом». */
export function notifications(): Notifications {
  globalForServices.__itNotifications ??= createNotifications({ db: db() });
  return globalForServices.__itNotifications;
}

/** Лента «Новости». */
export function news(): News {
  globalForServices.__itNews ??= createNews({
    db: db(),
    polls: polls(),
    quizzes: quizzes(),
    posts: newsPosts(),
  });
  return globalForServices.__itNews;
}

export function progress(): ProgressService {
  globalForServices.__itProgress ??= createProgress(db());
  return globalForServices.__itProgress;
}

export function library(): Library {
  globalForServices.__itLibrary ??= createLibrary(db());
  return globalForServices.__itLibrary;
}

export function db(): Database {
  globalForServices.__itDb ??= createDb(env().DATABASE_URL, { page: true });
  return globalForServices.__itDb;
}

export function builtinCaptcha(): BuiltinCaptcha {
  globalForServices.__itCaptcha ??= createBuiltinCaptcha(env().AUTH_SECRET);
  return globalForServices.__itCaptcha;
}

export function emailAuth(): EmailAuth {
  const e = env();
  globalForServices.__itEmailAuth ??= createEmailAuth({
    registrationOpen,
    db: db(),
    mailer: createSmtpMailer({
      host: e.SMTP_HOST,
      port: e.SMTP_PORT,
      secure: e.SMTP_SECURE,
      user: e.SMTP_USER,
      password: e.SMTP_PASSWORD,
      from: e.MAIL_FROM,
    }),
    appUrl: e.APP_URL,
    secret: e.AUTH_SECRET,
    brand: async (locale) => mailBrand(await getSite(), locale),
    formatTime: async (at, locale) => {
      const site = await getSite();
      const zone = site['site.time_zone'];
      // письма пишутся по-русски или по-арабски: время на том же языке
      const lang = formatLocale(mailLocale(locale, site['site.locales']));
      return `${longDate(at, zone, lang)}, ${timeIn(zone, at)} (${zoneName(zone, lang, at, 'short')})`;
    },
    verifyCaptcha:
      captchaKind(e) === 'builtin'
        ? builtinCaptcha().verify
        : createSmartCaptchaVerifier(e.SMARTCAPTCHA_SERVER_KEY),
  });
  return globalForServices.__itEmailAuth;
}

/** Новые аккаунты — только когда указано, кто отвечает за данные слушателей (ADR 0030). */
const registrationOpen = async () => (await operator().get()) !== null;

/** Оператор персональных данных: кто он и как с ним связаться. */
export function operator(): Operator {
  globalForServices.__itOperator ??= createOperator(db());
  return globalForServices.__itOperator;
}

/** Обновление сайта: просьба серверу и ход работы (ADR 0036). */
export function siteUpdates(): SiteUpdates {
  globalForServices.__itSiteUpdates ??= createSiteUpdates(db());
  return globalForServices.__itSiteUpdates;
}

/** Удаление своего аккаунта слушателем. */
export function accountDeletion(): AccountDeletion {
  globalForServices.__itAccountDeletion ??= createAccountDeletion({
    db: db(),
    secret: env().AUTH_SECRET,
  });
  return globalForServices.__itAccountDeletion;
}

export function mfa(): Mfa {
  globalForServices.__itMfa ??= createMfa({
    db: db(),
    secret: env().AUTH_SECRET,
    issuer: async () => (await getSiteText((await getSite())['site.locales'].default)).name,
  });
  return globalForServices.__itMfa;
}

/** Устройства, на которых команда просила не спрашивать код. */
export function trustedDevices(): TrustedDevices {
  globalForServices.__itDevices ??= createTrustedDevices({ db: db() });
  return globalForServices.__itDevices;
}

export function oauth(): OAuth {
  const e = env();
  globalForServices.__itOAuth ??= createOAuth({
    db: db(),
    appUrl: e.APP_URL,
    secret: e.AUTH_SECRET,
    registrationOpen,
    clients: {
      ...(e.VKID_CLIENT_ID ? { vk: { clientId: e.VKID_CLIENT_ID } } : {}),
      ...(e.YANDEX_CLIENT_ID
        ? { yandex: { clientId: e.YANDEX_CLIENT_ID, clientSecret: e.YANDEX_CLIENT_SECRET } }
        : {}),
    },
  });
  return globalForServices.__itOAuth;
}

/** Способы входа, для которых заданы ключи. */
export function oauthProviders(): OAuthProvider[] {
  return OAUTH_PROVIDERS.filter((provider) => oauth().isConfigured(provider));
}

/** null, если бот ещё не создан (TELEGRAM_BOT_USERNAME не задан). */
export function telegramLink() {
  const username = env().TELEGRAM_BOT_USERNAME;
  return username ? createTelegramLink({ db: db(), botUsername: username }) : null;
}
