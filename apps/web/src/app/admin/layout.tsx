// Platform admin console (D-153), served at /admin on the one address. Never indexed, English only, its own session
// (lib/admin-session.tsx), separate from the businesses' sign-in.
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AdminSessionProvider } from '@/lib/admin-session';
import './admin.css';

export const metadata: Metadata = {
  title: 'EziTrd Admin',
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: { children: ReactNode }) {
  return <AdminSessionProvider>{children}</AdminSessionProvider>;
}
