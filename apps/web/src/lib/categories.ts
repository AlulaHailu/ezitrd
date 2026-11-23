// Category tree helpers. The API returns a flat list (GET /api/categories); the web builds the tree.
export interface Category {
  id: string;
  parentId: string | null;
  name: string;
  sortOrder: number;
  isActive: boolean;
  itemCount: number;
  attributeCount: number;
}

export interface Attribute {
  id: string;
  name: string;
  dataType: 'text' | 'number' | 'select' | 'boolean' | 'date';
  options: string[] | null;
  isRequired: boolean;
  sortOrder: number;
  /** The category the attribute is defined in (this one or an ancestor). */
  definedIn: { id: string; name: string };
}

export interface CategoryDetail {
  category: Omit<Category, 'itemCount' | 'attributeCount'>;
  path: { id: string; name: string }[];
  attributes: Attribute[];
}

/** Depth-first order (parents before children, in the API's sort order) with each category's depth. */
export function flattenTree(cats: Category[]): { cat: Category; depth: number }[] {
  const children = new Map<string | null, Category[]>();
  for (const c of cats) {
    const list = children.get(c.parentId) ?? [];
    list.push(c);
    children.set(c.parentId, list);
  }
  const out: { cat: Category; depth: number }[] = [];
  const walk = (parentId: string | null, depth: number) => {
    for (const c of children.get(parentId) ?? []) {
      out.push({ cat: c, depth });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** Ids of a category and everything below it (a category cannot move under its own subtree). */
export function subtree(cats: Category[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of cats)
      if (c.parentId && out.has(c.parentId) && !out.has(c.id)) {
        out.add(c.id);
        grew = true;
      }
  }
  return out;
}

/** Indented label for a <select>: "— — Screen". */
export const indent = (name: string, depth: number) => `${'— '.repeat(depth)}${name}`;
