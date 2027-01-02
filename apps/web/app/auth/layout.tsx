import type { Metadata } from 'next';
import type { ReactNode } from 'react';

// Страницы входа не нужны в поиске.
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function AuthLayout({ children }: { children: ReactNode }) {
  return children;
}
