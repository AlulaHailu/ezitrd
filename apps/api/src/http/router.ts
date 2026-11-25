// Matches a method + path against the route table (replaces Fastify's router, D-127).
// Patterns are the ones in the route files: '/api/stores/:id'. Like Fastify: exact segments (no trailing-slash
// match), parameters are percent-decoded and never empty, a static segment beats a parameter. No match (unknown
// path OR wrong method) returns null; the caller answers 404 either way.

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

interface Compiled<T> {
  def: T;
  segments: { param: string | null; text: string }[];
}

export interface Match<T> {
  def: T;
  params: Record<string, string>;
}

/** Thrown for a path with bad percent-encoding; the caller answers 400. */
export class BadPath extends Error {
  constructor() {
    super('Bad path encoding');
  }
}

const split = (path: string) => path.split('/').slice(1); // '/api/x' -> ['api', 'x']

export function createRouter<T extends { method: Method; url: string }>(routes: readonly T[]) {
  const byMethod = new Map<string, Compiled<T>[]>();
  const seen = new Set<string>();
  for (const def of routes) {
    const segments = split(def.url).map((s) =>
      s.startsWith(':') ? { param: s.slice(1), text: '' } : { param: null, text: s },
    );
    const shape = `${def.method} /${segments.map((s) => (s.param === null ? s.text : ':')).join('/')}`;
    if (seen.has(shape)) throw new Error(`Duplicate route: ${def.method} ${def.url}`);
    seen.add(shape);
    const list = byMethod.get(def.method) ?? [];
    list.push({ def, segments });
    byMethod.set(def.method, list);
  }

  return {
    match(method: string, path: string): Match<T> | null {
      const parts = split(path);
      let best: Compiled<T> | null = null;
      for (const c of byMethod.get(method) ?? []) {
        if (c.segments.length !== parts.length) continue;
        const ok = c.segments.every((s, i) => (s.param === null ? s.text === parts[i] : parts[i] !== ''));
        if (ok && (!best || moreSpecific(c, best))) best = c;
      }
      if (!best) return null;
      const params: Record<string, string> = Object.create(null);
      best.segments.forEach((s, i) => {
        if (s.param === null) return;
        try {
          params[s.param] = decodeURIComponent(parts[i]!);
        } catch {
          throw new BadPath();
        }
      });
      return { def: best.def, params: { ...params } };
    },
  };
}

/** True when `a` has a static segment where `b` first has a parameter. */
function moreSpecific<T>(a: Compiled<T>, b: Compiled<T>): boolean {
  for (let i = 0; i < a.segments.length; i++) {
    const sa = a.segments[i]!.param === null;
    const sb = b.segments[i]!.param === null;
    if (sa !== sb) return sa;
  }
  return false;
}
