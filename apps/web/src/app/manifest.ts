// D-155 step 7: "Add to home screen". Served at /manifest.webmanifest; Next links it from every page of the root
// layout. One manifest for every business (one address, D-152): EziTrd's name, icon and colour, never a business's
// logo. No service worker: the app needs the internet (no offline copy), and the 15-minute idle sign-out (D-83)
// applies as in the browser. Icons: scripts/make-app-icons.mjs.
import type { MetadataRoute } from 'next';

/** EziTrd's green (the mark's colour), for the Android status bar and task switcher while the app is open. */
const APP_THEME_COLOR = '#0f5b43';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'EziTrd',
    short_name: 'EziTrd',
    description: 'Trading, stock and money for wholesalers',
    // Signed out, the app's pages send the user to /login?next=/dashboard (as in the browser).
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: APP_THEME_COLOR,
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
