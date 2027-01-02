import { currentUser } from '@/server/auth/cookies';
import { json } from '@/server/http';

export const dynamic = 'force-dynamic';

/** Кто вошёл: только роль и признак TOTP, без персональных данных. */
export async function GET(): Promise<Response> {
  const user = await currentUser();
  return json(
    user
      ? { signedIn: true, role: user.role, mfaSatisfied: user.mfaSatisfied }
      : { signedIn: false },
  );
}
