'use client';
// D-152: one address for every business. Before sign-in no business is known, so the sign-in pages show EziTrd
// itself (usePublicInfo: only the languages offered). After sign-in the app shows the business's name, colour and
// logo from /api/me (useBranding); the logo needs the access token, so it is fetched and shown as an object URL.
import { useEffect, useState } from 'react';
import { api, blobUrl, type Branding, type PublicInfo } from './api';
import { useSession } from './session';

/** Sent by Settings after the name, colour or logo changed, so the side menu shows the change at once. */
export const BRANDING_CHANGED = 'ezitrd:branding-changed';

/** The signed-in business's branding (call only inside the signed-in app). */
export function useBranding(): { branding: Branding | null; reload(): void } {
  const [branding, setBranding] = useState<Branding | null>(null);
  const [n, setN] = useState(0);
  // Wait for the session: on a full page load the access token comes from the refresh call, and a request sent
  // before it has no token (a 401 without a token is not retried). Fetch again when the business changes.
  const { session } = useSession();
  const workspaceId = session?.workspace.id ?? null;
  useEffect(() => {
    if (!workspaceId) return;
    api<{ tenant: Branding }>('/api/me')
      .then(({ tenant }) => {
        setBranding(tenant);
        document.documentElement.style.setProperty('--brand', tenant.brandColor);
      })
      .catch(() => undefined); // signed out meanwhile: the shell sends the person to /login
  }, [n, workspaceId]);
  useEffect(() => {
    const again = () => setN((x) => x + 1);
    window.addEventListener(BRANDING_CHANGED, again);
    return () => window.removeEventListener(BRANDING_CHANGED, again);
  }, []);
  return { branding, reload: () => setN((x) => x + 1) };
}

/** The logo as something <img src> can show, or null while loading / when there is none. */
export function useLogo(logoUrl: string | null | undefined): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!logoUrl) {
      setSrc(null);
      return;
    }
    let url: string | null = null;
    let live = true;
    blobUrl(logoUrl)
      .then((u) => {
        url = u;
        if (live) setSrc(u);
        else URL.revokeObjectURL(u);
      })
      .catch(() => live && setSrc(null));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [logoUrl]);
  return src;
}

/** For the sign-in pages: the languages offered (the switch shows only when there is a choice). */
export function usePublicInfo(): PublicInfo | null {
  const [info, setInfo] = useState<PublicInfo | null>(null);
  useEffect(() => {
    api<PublicInfo>('/api/public/branding')
      .then(setInfo)
      .catch(() => setInfo({ languages: ['en'] }));
  }, []);
  return info;
}
