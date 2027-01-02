import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { UnlockLogin } from '@/components/auth/token-forms';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('auth'))('unlockTitle') };
}

export default function Page() {
  return <UnlockLogin />;
}
