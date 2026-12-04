import { categoryChildren, categoryPath, type CategoryNode } from "@/lib/shop-category-tree";

export function ShopCategorySelect({ categories, value, onChange, emptyLabel = "全部分类" }: {
  categories: CategoryNode[];
  value: string;
  onChange: (id: string) => void;
  emptyLabel?: string;
}) {
  const path = categoryPath(categories, value);
  const cls = "rounded-md border border-white/10 bg-white/5 px-2 py-1.5 text-sm [&>option]:bg-[#0E1626]";
  return (
    <div className="flex flex-wrap gap-2">
      {[0, 1, 2].map((level) => {
        const parent = level === 0 ? null : path[level - 1]?.id;
        if (level > 0 && !parent) return null;
        const options = categoryChildren(categories, parent ?? null);
        if (level > 0 && options.length === 0) return null;
        return <select key={level} aria-label={`${level + 1}级分类`} className={cls}
          value={path[level]?.id ?? ""} onChange={(e) => onChange(e.target.value || parent || "")}>
          <option value="">{level === 0 ? emptyLabel : `全部${level === 1 ? "二" : "三"}级分类`}</option>
          {options.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>;
      })}
    </div>
  );
}
