import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { parsePage } from '@/lib/format';
import { getLocale } from '@/server/prefs';
import { getNavLabel } from '@/server/site-config';
import { SectionView } from './section-view';

export async function generateMetadata(): Promise<Metadata> {
  return {
    title:
      (await getNavLabel('lectures', await getLocale())) ??
      (await getTranslations('lectures'))('title'),
  };
}

export default async function Page({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  return <SectionView page={parsePage((await searchParams).page)} />;
}
