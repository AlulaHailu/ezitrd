'use client';
import { useEffect, useState } from 'react';
import { api, type Branding } from './api';

/** Tenant name, colour and logo for the current host (public endpoint, used before sign-in). */
export function useBranding(): { branding: Branding | null; notFound: boolean; reload(): void } {
  const [branding, setBranding] = useState<Branding | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    api<Branding>('/api/public/branding')
      .then((b) => {
        setBranding(b);
        document.documentElement.style.setProperty('--brand', b.brandColor);
      })
      .catch(() => setNotFound(true));
  }, [n]);
  return { branding, notFound, reload: () => setN((x) => x + 1) };
}
