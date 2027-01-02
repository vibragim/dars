import Link from '@/components/link';
import { getTranslations } from 'next-intl/server';
import { Icon } from './icons';

/** «Изменить» на странице сайта — видит только команда. */
export async function EditLink({ href }: { href: string }) {
  const t = await getTranslations('lectures');
  return (
    <Link
      href={href}
      className="flex min-h-11 items-center gap-2 self-start text-accent underline underline-offset-4"
    >
      <Icon name="pencil" width={18} height={18} />
      {t('edit')}
    </Link>
  );
}
