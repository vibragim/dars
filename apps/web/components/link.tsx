'use client';

import NextLink, { useLinkStatus } from 'next/link';
import { useEffect, type ComponentProps } from 'react';
import { beginNavigation } from '@/lib/nav-pending';

function Pending({ href }: { href: string }) {
  const { pending } = useLinkStatus();
  useEffect(() => (pending ? beginNavigation(href) : undefined), [pending, href]);
  return null;
}

/** Ссылка внутри сайта: пока страница открывается, вверху идёт полоса (NavProgress). */
export default function Link({
  href,
  children,
  ...props
}: ComponentProps<typeof NextLink> & { href: string }) {
  return (
    <NextLink href={href} {...props}>
      {children}
      <Pending href={href} />
    </NextLink>
  );
}
