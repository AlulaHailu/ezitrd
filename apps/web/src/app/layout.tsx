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
