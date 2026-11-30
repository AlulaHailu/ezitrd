// Ethiopian calendar <-> Gregorian (Q13, D-109). Display/entry layer only: the database stores Gregorian dates
// (D-04). Pure integer arithmetic through the Julian Day Number (JDN); no Date objects, so no time-zone effects.
//
// Ethiopian (Amete Mihret) calendar: 12 months of 30 days + Pagume (month 13) with 5 days, 6 in a leap year.
// A year is a leap year when year % 4 === 3 (2015, 2019, ...). The year starts on Meskerem 1 = 11 September,
// or 12 September when the Ethiopian year that just ended was a leap year (the one before a Gregorian leap year).
// Day counts are small integers, so plain JS numbers are exact here (the no-floats rule is about money/qty).

import type { Language } from './i18n';

export interface EthiopianDate {
  year: number;
  month: number; // 1..13 (13 = Pagume)
  day: number; // 1..30, Pagume 1..5 or 1..6
}

export const ETHIOPIAN_MONTHS = [
  'Meskerem',
  'Tikimt',
  'Hidar',
  'Tahsas',
  'Tir',
  'Yekatit',
  'Megabit',
  'Miyazya',
  'Ginbot',
  'Sene',
  'Hamle',
  'Nehase',
  'Pagume',
] as const;

/** D-149: the same months in Amharic (Ethiopic letters). DRAFT, part of the native review (Q22). */
export const ETHIOPIAN_MONTHS_AM = [
  'መስከረም',
  'ጥቅምት',
  'ኅዳር',
  'ታኅሣሥ',
  'ጥር',
  'የካቲት',
  'መጋቢት',
  'ሚያዝያ',
  'ግንቦት',
  'ሰኔ',
  'ሐምሌ',
  'ነሐሴ',
  'ጳጉሜ',
] as const;

/** Month names for a language (1 = Meskerem ... 13 = Pagume, at index month - 1). */
export const ethiopianMonthNames = (lang: Language = 'en'): readonly string[] =>
  lang === 'am' ? ETHIOPIAN_MONTHS_AM : ETHIOPIAN_MONTHS;

const ETHIOPIC_EPOCH = 1723856; // JDN offset of the Amete Mihret era (Beyene-Kudlek)

export const isEthiopianLeapYear = (year: number): boolean => ((year % 4) + 4) % 4 === 3;

export function daysInEthiopianMonth(year: number, month: number): number {
  if (month < 1 || month > 13) throw new RangeError(`Ethiopian month must be 1..13, got ${month}`);
  if (month < 13) return 30;
  return isEthiopianLeapYear(year) ? 6 : 5;
}

function isoParts(iso: string): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) throw new RangeError(`Expected YYYY-MM-DD, got ${iso}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (!dim || d < 1 || d > dim) throw new RangeError(`Not a real date: ${iso}`);
  return [y, mo, d];
}

// Fliegel & Van Flandern, proleptic Gregorian calendar.
function gregorianToJdn(y: number, m: number, d: number): number {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return (
    d +
    Math.floor((153 * mm + 2) / 5) +
    365 * yy +
    Math.floor(yy / 4) -
    Math.floor(yy / 100) +
    Math.floor(yy / 400) -
    32045
  );
}

function jdnToGregorian(jdn: number): string {
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  const day = e - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = 100 * b + d - 4800 + Math.floor(m / 10);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function ethiopianToJdn({ year, month, day }: EthiopianDate): number {
  return ETHIOPIC_EPOCH + 365 + 365 * (year - 1) + Math.floor(year / 4) + 30 * month + day - 31;
}

function jdnToEthiopian(jdn: number): EthiopianDate {
  const r = (((jdn - ETHIOPIC_EPOCH) % 1461) + 1461) % 1461;
  const n = (r % 365) + 365 * Math.floor(r / 1460);
  const year = 4 * Math.floor((jdn - ETHIOPIC_EPOCH) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460);
  return { year, month: Math.floor(n / 30) + 1, day: (n % 30) + 1 };
}

/** '2024-09-11' -> { year: 2017, month: 1, day: 1 } */
export function toEthiopian(isoDate: string): EthiopianDate {
  const [y, m, d] = isoParts(isoDate);
  return jdnToEthiopian(gregorianToJdn(y, m, d));
}

/** { year: 2017, month: 1, day: 1 } -> '2024-09-11'. Refuses dates that do not exist (e.g. Pagume 6 in 2016). */
export function toGregorian(e: EthiopianDate): string {
  if (![e.year, e.month, e.day].every(Number.isInteger) || e.year < 1)
    throw new RangeError('Not a valid Ethiopian date');
  if (e.day < 1 || e.day > daysInEthiopianMonth(e.year, e.month)) {
    throw new RangeError(`${ETHIOPIAN_MONTHS[e.month - 1]} ${e.year} has no day ${e.day}`);
  }
  return jdnToGregorian(ethiopianToJdn(e));
}

/** '2024-09-11' -> 'Meskerem 1, 2017'; in Amharic 'መስከረም 1, 2017' (ordinary digits, D-149). */
export function formatEthiopian(isoDate: string, lang: Language = 'en'): string {
  const e = toEthiopian(isoDate);
  return `${ethiopianMonthNames(lang)[e.month - 1]} ${e.day}, ${e.year}`;
}
