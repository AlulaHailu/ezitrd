import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { FormCheck } from '@/components/FormCheck';
import { ConfirmProvider } from '@/lib/confirm';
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
          <ConfirmProvider>{children}</ConfirmProvider>
          <FormCheck />
        </SessionProvider>
      </body>
    </html>
  );
}
