import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { FormCheck } from '@/components/FormCheck';
import { TableCards } from '@/components/TableCards';
import { ConfirmProvider } from '@/lib/confirm';
import { LanguageProvider } from '@/lib/i18n';
import { SessionProvider } from '@/lib/session';
import './globals.css';

export const metadata: Metadata = {
  title: 'EziTrd',
  description: 'Trading, stock and money for wholesalers',
  // D-155 step 7: browser-tab icon and the iPhone / iPad home-screen icon and name (Android reads app/manifest.ts).
  icons: {
    // Tab icon: the mark on a white circle, visible on dark and coloured tab bars (SVG; PNG for Safari).
    icon: [
      { url: '/icons/favicon.svg', type: 'image/svg+xml' },
      { url: '/icons/favicon-48.png', sizes: '48x48', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180' }],
  },
  appleWebApp: { capable: true, title: 'EziTrd', statusBarStyle: 'default' },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <SessionProvider>
          {/* In-app confirmation box and form messages instead of browser pop-ups (D-144). */}
          {/* D-149: screen language (user's choice; before sign-in the cookie). */}
          <LanguageProvider>
            <ConfirmProvider>{children}</ConfirmProvider>
            <FormCheck />
            {/* D-155: list tables as cards on phones. */}
            <TableCards />
          </LanguageProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
