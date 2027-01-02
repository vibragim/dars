import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { pickText } from '@it/shared';
import { parsePage } from '@/lib/format';
import { library } from '@/server/services';
import { getTextContext } from '@/server/site-config';
import { SectionView } from '../section-view';

type Props = {
  params: Promise<{ section: string }>;
  searchParams: Promise<{ page?: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { section } = await params;
  const ctx = await getTextContext();
  const found = (await library().sections()).find((s) => s.key === section);
  if (!found) notFound();
  return { title: pickText(found.label, ctx.locale, ctx.main) };
}

export default async function Page({ params, searchParams }: Props) {
  const [{ section }, { page }] = await Promise.all([params, searchParams]);
  return <SectionView sectionKey={section} page={parsePage(page)} />;
}
