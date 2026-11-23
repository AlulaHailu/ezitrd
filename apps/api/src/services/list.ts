// Small helpers shared by list endpoints.

/** Case-insensitive "contains" pattern for LIKE, with the user's % _ \ escaped so they match literally. */
export function likePattern(q: string): string {
  return `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Keeps only the keys whose value is not undefined (Kysely would reject an UPDATE with nothing to SET). */
export function defined<T extends Record<string, unknown>>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}
