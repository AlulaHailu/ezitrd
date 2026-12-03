'use client';
// D-155 step 2: every list table becomes cards on a phone (see lib/table-cards.ts). Mounted once in the root layout,
// so the business app, the support view and the platform console all get it.
import { useEffect } from 'react';
import { watchTables } from '@/lib/table-cards';

export function TableCards() {
  useEffect(() => watchTables(document.body), []);
  return null;
}
