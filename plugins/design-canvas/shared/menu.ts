export type DesignSection = "recent" | "earlier" | "archived";

export function designSection(design: { archived?: boolean; inherited?: boolean }): DesignSection {
  if (design.archived) return "archived";
  if (design.inherited) return "earlier";
  return "recent";
}

export function designMatches(design: { title: string; slug: string }, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return design.title.toLowerCase().includes(needle) || design.slug.toLowerCase().includes(needle);
}

export function byRecent<T extends { updatedAt?: number; title: string }>(a: T, b: T): number {
  return (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.title.localeCompare(b.title);
}
