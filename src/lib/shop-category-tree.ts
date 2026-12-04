export type CategoryNode = { id: string; parent_id?: string | null; name: string; slug: string; name_en?: string | null };

export function categoryPath<T extends CategoryNode>(nodes: T[], id: string): T[] {
  const byId = new Map(nodes.map((c) => [c.id, c]));
  const path: T[] = [];
  const seen = new Set<string>();
  for (let node = byId.get(id); node && !seen.has(node.id); node = node.parent_id ? byId.get(node.parent_id) : undefined) {
    seen.add(node.id);
    path.unshift(node);
  }
  return path;
}

export function categoryChildren<T extends CategoryNode>(nodes: T[], parent: string | null): T[] {
  return nodes.filter((c) => (c.parent_id ?? null) === parent);
}

export function categoryDescendants<T extends CategoryNode>(nodes: T[], id: string): string[] {
  const ids = new Set([id]);
  const visit = (parent: string) => {
    for (const child of categoryChildren(nodes, parent)) {
      if (ids.has(child.id)) continue;
      ids.add(child.id);
      visit(child.id);
    }
  };
  visit(id);
  return [...ids];
}

export function categoryLabel<T extends CategoryNode>(nodes: T[], id: string, lang: "zh" | "en" = "zh") {
  return categoryPath(nodes, id).map((c) => lang === "en" ? c.name_en || c.name : c.name).join(" / ");
}
