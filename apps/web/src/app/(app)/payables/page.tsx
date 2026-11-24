'use client';
// Payables aging (reports.view): what we owe vendors, by days past due (D-117).
import { AgingPage } from '@/lib/aging';

export default function PayablesPage() {
  return <AgingPage kind="vendor" />;
}
