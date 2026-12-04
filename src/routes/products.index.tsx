import { createFileRoute } from "@tanstack/react-router";
import { queryOptions, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useApp } from "@/lib/i18n";
import { ProductCard } from "@/components/site/ProductCard";
import { Search, User, Package, CircleHelp } from "lucide-react";
import { listPublicProducts, listPublicCategories } from "@/lib/shop-public.functions";
import { adaptProduct, adaptCategories } from "@/lib/shop-adapter";
import { categoryPath } from "@/lib/shop-category-tree";

const catsQO = queryOptions({
  queryKey: ["public", "categories"],
  queryFn: () => listPublicCategories(),
  staleTime: 60_000,
});

const pageSize = 48;
type Mode = "all" | "single" | "pack" | "unknown";
const productsQO = (category?: string, q = "", page = 1, mode: Mode = "all") => queryOptions({
  queryKey: ["public", "products", category, q, page, mode],
  queryFn: () => listPublicProducts({ data: { category, q: q.trim() || undefined, limit: pageSize, page, saleMode: mode === "all" ? undefined : mode } }),
  staleTime: 60_000,
});

export const Route = createFileRoute("/products/")({
  head: () => ({
    links: [
      { rel: "preconnect", href: "https://images.frxs.com" },
      { rel: "preconnect", href: "https://images.erp2.frxs.com" },
    ],
    meta: [
      { title: "商品 / Shop — SinoCargo" },
      { name: "description", content: "Browse curated China-sourced products shipped to Canada — personal retail and business wholesale (MOQ, OEM)." },
      { property: "og:title", content: "Shop — SinoCargo" },
      { property: "og:description", content: "China-sourced products, personal & business purchasing, dual-currency, shipped to Canada." },
    ],
  }),
  loader: ({ context }) => {
    return Promise.all([
      context.queryClient.ensureQueryData(catsQO),
      context.queryClient.ensureQueryData(productsQO()),
    ]);
  },
  errorComponent: ({ error }) => <div className="p-10 text-center text-destructive">{error instanceof Error ? error.message : String(error)}</div>,
  notFoundComponent: () => <div className="p-10 text-center">Not found</div>,
  component: ProductsPage,
});

function ProductsPage() {
  const { lang, t } = useApp();
  const { data: catData } = useSuspenseQuery(catsQO);
  const categories = useMemo(() => adaptCategories(catData.items), [catData]);

  const [mode, setMode] = useState<Mode>("all");
  const [catId, setCatId] = useState("");
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const path = categoryPath(catData.items, catId);
  const category = path.at(-1)?.slug;
  const prodQ = useQuery(productsQO(category, q, page, mode));
  const products = useMemo(() => (prodQ.data?.items ?? []).map(adaptProduct), [prodQ.data]);
  const totalPages = Math.max(1, Math.ceil((prodQ.data?.total ?? 0) / pageSize));
  const chooseCategory = (id: string) => { setCatId(id); setPage(1); };

  const list = products;

  const modes: { key: Mode; label: string; desc: string; icon: React.ReactNode }[] = [
    { key: "all", label: t("ptype.all"), desc: lang === "zh" ? "浏览全部商品" : "Browse everything", icon: <Search className="h-4 w-4" /> },
    { key: "single", label: lang === "zh" ? "个人采购" : "Personal purchasing", desc: lang === "zh" ? "按单件商品下单" : "Order individual retail items", icon: <User className="h-4 w-4" /> },
    { key: "pack", label: lang === "zh" ? "商业采购" : "Business purchasing", desc: lang === "zh" ? "按整盒、整袋、整箱下单" : "Order full boxes, bags or cases", icon: <Package className="h-4 w-4" /> },
    { key: "unknown", label: lang === "zh" ? "规格待确认" : "Pack size unconfirmed", desc: lang === "zh" ? "包装内件数尚未核实" : "Package contents not yet confirmed", icon: <CircleHelp className="h-4 w-4" /> },
  ];

  return (
    <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:py-14">
      <header className="mb-8">
        <h1 className="font-display text-3xl font-bold sm:text-4xl">{t("nav.products")}</h1>
        <p className="mt-2 text-ink-soft">{lang === "zh" ? "源头直采 · 中国发货 · 集运到加" : "Source direct · Ship from China · Consolidate to Canada"}</p>
      </header>

      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {modes.map((m) => {
          const active = mode === m.key;
          return (
            <button
              key={m.key}
              onClick={() => { setMode(m.key); setPage(1); }}
              className={`group flex items-start gap-3 rounded-2xl border p-4 text-left transition ${
                active ? "border-brand bg-brand/5 shadow-glow" : "border-border bg-surface hover:border-brand/40"
              }`}
            >
              <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ${active ? "bg-brand text-brand-foreground" : "bg-accent text-ink-soft"}`}>{m.icon}</span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{m.label}</span>
                <span className="block text-xs text-ink-soft">{m.desc}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
          <input
            value={q}
            onChange={(e) => { setQ(e.target.value); setPage(1); }}
            placeholder={lang === "zh" ? "搜索商品..." : "Search products..."}
            className="h-11 w-full rounded-full border border-border bg-surface pl-10 pr-4 text-sm outline-none ring-brand/30 focus:border-brand focus:ring-2"
          />
        </div>
      </div>

      <div className="mb-6 rounded-2xl border border-brand/20 bg-brand/5 p-4 sm:p-5">
        <p className="text-sm font-medium text-foreground">
          <span className="mr-1 text-brand">💡</span>
          {lang === "zh" ? "推荐好物奖励：联系客服，推荐好物，客服采纳后得 $5 余额。" : "Recommend good products: contact customer service, and earn $5 credit after adoption."}
        </p>
        <p className="mt-2 text-sm font-medium text-foreground">
          <span className="mr-1 text-brand">🏭</span>
          {lang === "zh" ? "推荐厂家：经由客户推荐并协助接洽的物品，提成该物品销售额的 1%-5%。" : "Recommend a manufacturer: receive 1%-5% commission on sales for items you refer and help us connect with."}
        </p>
      </div>

      <div className="mb-8 space-y-3 rounded-2xl border border-border bg-surface p-4">
        {[0, 1, 2].map(level => {
          const parent = level === 0 ? null : path[level - 1]?.id;
          if (level > 0 && !parent) return null;
          const options = categories.filter(c => c.parentId === parent);
          if (level > 0 && !options.length) return null;
          const allSelected = !path[level];
          const pill = (active: boolean) => `shrink-0 rounded-full border px-4 py-1.5 text-xs font-medium transition ${active ? "border-foreground bg-foreground text-background" : "border-border bg-surface hover:border-brand/40"}`;
          return <div key={level} className="flex flex-wrap items-center gap-2">
            <span className="w-20 text-xs font-semibold text-ink-soft">{lang === "zh" ? `${["一", "二", "三"][level]}级分类` : `Level ${level + 1}`}</span>
            <button onClick={() => chooseCategory(parent ?? "")} className={pill(allSelected)}>{lang === "zh" ? "全部" : "All"}</button>
            {options.map(c => <button key={c.id} onClick={() => chooseCategory(c.id)} className={pill(path[level]?.id === c.id)}>{level === 0 && <span className="mr-1">{c.icon}</span>}{c.name[lang]}</button>)}
          </div>;
        })}
      </div>

      {prodQ.isLoading ? <div className="py-20 text-center text-ink-soft">{lang === "zh" ? "加载中…" : "Loading…"}</div> : prodQ.isError ? <div className="py-20 text-center text-destructive">{String(prodQ.error)}</div> : list.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-surface py-20 text-center text-ink-soft">
          {lang === "zh" ? "没有匹配的商品" : "No products match your filters."}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {list.map((p, i) => <ProductCard key={p.slug} p={p} eager={i < 4} priority={i === 0} />)}
        </div>
      )}
      {totalPages > 1 && <div className="mt-6 flex items-center justify-center gap-3 text-sm">
        <button disabled={page <= 1} onClick={() => setPage(p => p - 1)} className="rounded border px-3 py-2 disabled:opacity-40">{lang === "zh" ? "上一页" : "Previous"}</button>
        <span>{page} / {totalPages}</span>
        <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)} className="rounded border px-3 py-2 disabled:opacity-40">{lang === "zh" ? "下一页" : "Next"}</button>
      </div>}
    </div>
  );
}
