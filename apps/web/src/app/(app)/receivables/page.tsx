'use client';
// Receivables aging (reports.view): what customers owe, by days past due (D-117).
import { AgingPage } from '@/lib/aging';

export default function ReceivablesPage() {
  return <AgingPage kind="customer" />;
}
