/** Почему не ушло пробное письмо: слово, которое программа-установщик объясняет лектору. */
export type MailProblem = 'auth' | 'connect' | 'rejected' | 'other';

const CONNECT = ['ETIMEDOUT', 'ECONNECTION', 'ECONNREFUSED', 'ECONNRESET', 'ESOCKET', 'EDNS'];

export function mailProblem(error: unknown): MailProblem {
  const { code } = (error ?? {}) as { code?: unknown };
  if (code === 'EAUTH' || code === 'ENOAUTH') return 'auth';
  if (code === 'EENVELOPE' || code === 'EMESSAGE') return 'rejected';
  return CONNECT.includes(String(code)) ? 'connect' : 'other';
}
