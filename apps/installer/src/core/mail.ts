/** Почтовые службы, для которых лектору не нужно знать адрес сервера. */
const SERVERS: Record<string, string> = {
  'smtp.yandex.ru': 'yandex.ru ya.ru yandex.com yandex.by yandex.kz narod.ru',
  'smtp.mail.ru': 'mail.ru inbox.ru list.ru bk.ru internet.ru xmail.ru',
};

/** null — служба неизвестна, адрес сервера исходящей почты нужно спросить. */
export function mailServer(email: string): string | null {
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  const found = Object.entries(SERVERS).find(([, domains]) => domains.split(' ').includes(domain));
  return found?.[0] ?? null;
}

/** Настройки для deploy/site.sh. Порт 465 — шифрование с первого байта, его знают все службы. */
export function mailInput(form: { email: string; password: string; server: string; to: string }) {
  const email = form.email.trim();
  return {
    SMTP_HOST: mailServer(email) ?? form.server.trim().toLowerCase(),
    SMTP_PORT: '465',
    SMTP_SECURE: 'true',
    SMTP_USER: email,
    // Яндекс показывает пароль приложения группами через пробел
    SMTP_PASSWORD: form.password.replace(/\s+/g, ''),
    MAIL_TO: form.to.trim() || email,
  };
}
