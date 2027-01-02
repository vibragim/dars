import nodemailer from 'nodemailer';

export type MailMessage = {
  to: string;
  subject: string;
  text: string;
  /** Где выключить такие письма: заголовок List-Unsubscribe (у уведомлений, ADR 0020). */
  listUnsubscribe?: string;
};

/** Ящика нет — прямо словами или кодом, каким бы ни был остальной ответ (Mail.ru, Postfix, Gmail). */
const NO_MAILBOX =
  /\b5\.1\.[13]\b|\b5\.4\.1\b|no such (user|recipient|mailbox|address)|invalid (mailbox|recipient)|unknown (user|recipient|mailbox)|(user|recipient|mailbox|account)( is)? (unknown|not found)|(user|recipient|mailbox|account) (does not|doesn't) exist|\btarget address\b/i;
/** Ящик переполнен или заморожен — беда получателя, а не нашей почты. */
const MAILBOX_FULL = /\b5\.2\.2\b|\bmailbox\b.{0,80}\b(full|frozen)\b/i;
/** Не нравится наш собственный адрес отправителя: слова о ящике — о нём, а не о получателе. */
const SENDER = /\bsender\b/i;
/** Нас не пускают или мы упёрлись в лимит отправки: это настройка сайта, повторить. */
const OUR_FAULT =
  /\b5\.7\.\d|\b5\.4\.5\b|relay|auth|denied|blocked|spam|policy|quota|limit|too many|\brate\b|\bhelo\b|\behlo\b|starttls|not allowed to send/i;
/** Не приняли саму команду или соединение: об адресе эти коды ничего не говорят. */
const NOT_ABOUT_ADDRESS = new Set([501, 503, 521, 530]);

/**
 * Почтовый сервер окончательно отказался от этого адреса (ящика нет): повтор не
 * поможет, и это не сбой почты сайта. Отказ по правилам самого сервера (5.7.x,
 * relay, авторизация, лимит) — наша настройка, он сюда не входит.
 */
export function isAddressRejected(error: unknown): boolean {
  const e = error as { command?: unknown; responseCode?: unknown; response?: unknown } | null;
  if (e?.command !== 'RCPT TO' || typeof e.responseCode !== 'number') return false;
  if (e.responseCode < 500) return false;
  // сервер повторяет адрес в ответе: слова из него (no.spam@…) — не причина отказа
  const reason = String(e.response ?? '').replace(/<[^>]*>|\S+@\S+/g, ' ');
  if (SENDER.test(reason)) return false;
  if (NO_MAILBOX.test(reason) || MAILBOX_FULL.test(reason)) return true;
  return !NOT_ABOUT_ADDRESS.has(e.responseCode) && !OUR_FAULT.test(reason);
}

/**
 * Столько адресов подряд отвергнуто, и ни одного принятого письма — дело уже не в
 * адресах: дальше отказ считается сбоем почты, письма ждут повтора.
 */
const REJECTED_IN_A_ROW = 3;

/** Счёт отказов подряд: у каждого обработчика свой, в памяти. */
export function createRejections() {
  let row = 0;
  return {
    accepted: () => {
      row = 0;
    },
    /** true — адрес плохой, письмо больше не слать; false — сбой, повторить. */
    final: (error: unknown): boolean => {
      if (!isAddressRejected(error)) return false;
      row += 1;
      return row <= REJECTED_IN_A_ROW;
    },
  };
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

export function createSmtpMailer(config: {
  host: string;
  port: number;
  secure: boolean;
  user?: string | undefined;
  password?: string | undefined;
  from: string;
}): Mailer {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    // Почта зависла — ошибка через минуту, а не через 10 (умолчание nodemailer):
    // письмо уйдёт повтором, а не займёт обработчик и запрос сайта.
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
    ...(config.user ? { auth: { user: config.user, pass: config.password ?? '' } } : {}),
  });
  return {
    async send({ listUnsubscribe, ...message }) {
      await transport.sendMail({
        from: config.from,
        ...message,
        ...(listUnsubscribe ? { list: { unsubscribe: listUnsubscribe } } : {}),
      });
    },
  };
}

/** Почта из окружения — для обработчиков, которые запускаются отдельно от сайта. */
export function mailerFrom(env: Record<string, string | undefined>): Mailer | null {
  if (!env.SMTP_HOST || !env.SMTP_PORT || !env.MAIL_FROM) return null;
  return createSmtpMailer({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT),
    secure: env.SMTP_SECURE === 'true',
    user: env.SMTP_USER,
    password: env.SMTP_PASSWORD,
    from: env.MAIL_FROM,
  });
}
