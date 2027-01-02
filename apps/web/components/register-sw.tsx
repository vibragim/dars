'use client';

import { useEffect } from 'react';

/** Service worker только в проде: в разработке он мешает перезагрузке. */
export function RegisterServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    const version = encodeURIComponent(process.env.NEXT_PUBLIC_APP_VERSION ?? 'dev');
    navigator.serviceWorker.register(`/sw.js?v=${version}`, { scope: '/' }).catch(() => {});
  }, []);
  return null;
}
