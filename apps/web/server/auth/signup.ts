import { z } from 'zod';
import { decrypt, deriveKey, encrypt } from '../crypto';

/** Столько же живёт ссылка из письма: пока она годна, можно попросить и новый код. */
export const SIGNUP_TTL_MS = 24 * 3_600_000;

const SignupSchema = z.object({
  ticket: z.string().regex(/^[\w-]{43}$/),
  email: z.string(),
  next: z.string().nullable(),
});
export type Signup = z.infer<typeof SignupSchema>;

/** Начатая регистрация для cookie. Зашифрована: почта не лежит на устройстве открыто. */
export function sealSignup(secret: string, signup: Signup, now = new Date()): string {
  const exp = now.getTime() + SIGNUP_TTL_MS;
  return encrypt(deriveKey(secret, 'signup'), JSON.stringify({ ...signup, exp }));
}

export function openSignup(secret: string, sealed: string | undefined, now: Date): Signup | null {
  if (!sealed) return null;
  try {
    const { exp, ...signup } = SignupSchema.extend({ exp: z.number() }).parse(
      JSON.parse(decrypt(deriveKey(secret, 'signup'), sealed)),
    );
    return exp > now.getTime() ? signup : null;
  } catch {
    return null;
  }
}
