"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { resolveCourseIdClient } from "@/lib/supabase/course-context";
import { COURSE_AREAS } from "@/lib/areas";
import { GRASS_TYPE_AREAS, GRASS_TYPE_AREA_LABEL, type GrassTypeArea } from "@/lib/grassTypes";
import { recordApplicationExpense } from "@/lib/applicationExpenses";
import { PRODUCT_CATEGORIES, CATEGORY_LABEL, CATEGORY_TO_BUDGET_NAME, type ProductCategory } from "@/lib/pestCategorization";
import QuantityInput from "@/components/ui/QuantityInput";
import CurrencyInput from "@/components/ui/CurrencyInput";
import MixBar from "@/components/turf-health/MixBar";
import { rateFactor, rateUnitsFor, type MixLine, type SavedMix } from "@/lib/mixes";

interface Product {
  id: string;
  name: string;
  category: ProductCategory;
  unit: string;
  unit_cost: number | null;
  current_stock: number;
  reapply_gdd: number | null;
}

const emptyHeader = { area: "", applied_at: "", notes: "", area_sqft: "" };
const emptyLine = {
  productId: "",
  customName: "",
  category: "other" as ProductCategory,
  target: "",
  rei_hours: "",
  quantity_used: "",
  cost: "",
  n_lbs_per_1000: "",
  rate_per_1000: "",
  rate_unit: "",
  reapply_gdd: "",
  cost_per_1000: "",
};

// Robert's ask: rate (from the product label, "X per 1000 sq ft") x area
// actually being treated -> the product amount, instead of doing the
// math by hand. Returns "" (not "0") when there's not enough to compute,
// so callers can tell "no calculation happened" from "the result is zero."
function quantityFromRate(rate: string, sqft: string, factor = 1): string {
  const r = parseFloat(rate);
  const s = parseFloat(sqft);
  if (Number.isNaN(r) || Number.isNaN(s) || s <= 0) return "";
  return String(Number(((r / 1000) * s * factor).toFixed(4)));
}

// The rate unit in use on a line: what was picked, or the product's own unit.
function factorFor(line: typeof emptyLine, products: Product[]): number {
  const product = products.find((p) => p.id === line.productId);
  return product ? rateFactor(line.rate_unit, product.unit) : 1;
}

// Recalculates one line's amount and cost for the area being treated.
function scaledToArea(line: typeof emptyLine, products: Product[], sqft: string): typeof emptyLine {
  let next = line;
  const s = parseFloat(sqft);
  if (next.cost_per_1000 && s > 0) next = { ...next, cost: ((Number(next.cost_per_1000) * s) / 1000).toFixed(2) };
  if (!next.productId) return next;
  const quantity = quantityFromRate(next.rate_per_1000, sqft, factorFor(next, products));
  return quantity ? withRecomputedCost({ ...next, quantity_used: quantity }, products) : next;
}

// Same cost formula already used inline in updateLine, pulled out so the
// header's area_sqft handler (which recomputes every line at once, not
// just the one being edited) doesn't duplicate it.
function withRecomputedCost(line: typeof emptyLine, products: Product[]): typeof emptyLine {
  const product = products.find((p) => p.id === line.productId);
  const qty = parseFloat(line.quantity_used);
  if (product?.unit_cost != null && !Number.isNaN(qty)) {
    return { ...line, cost: (Number(product.unit_cost) * qty).toFixed(2) };
  }
  return line;
}

function toLocalDatetimeInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function resolveCategory(line: typeof emptyLine, products: Product[]): ProductCategory {
  const product = products.find((p) => p.id === line.productId);
  return product ? product.category : line.category;
}

// Course Setup's area labels (Greens/Tees/Fairways/Rough) match the first
// four COURSE_AREAS entries exactly — reverse GRASS_TYPE_AREA_LABEL so an
// Area selection here can look up the matching stored sq ft, if any.
const AREA_LABEL_TO_GRASS_TYPE_AREA: Partial<Record<string, GrassTypeArea>> = Object.fromEntries(
  GRASS_TYPE_AREAS.map((area) => [GRASS_TYPE_AREA_LABEL[area], area])
);

export default function LogApplicationForm({ onLogged }: { onLogged?: () => void }) {
  const [courseId, setCourseId] = useState<string | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [courseSqft, setCourseSqft] = useState<Partial<Record<GrassTypeArea, number>>>({});
  const [open, setOpen] = useState(false);
  const [header, setHeader] = useState(emptyHeader);
  const [lines, setLines] = useState([{ ...emptyLine }]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mixId, setMixId] = useState("");

  useEffect(() => {
    async function load() {
      const supabase = createClient();
      const context = await resolveCourseIdClient(supabase);
      if (!context) return;
      setCourseId(context.courseId);

      const [{ data: prods }, { data: course }] = await Promise.all([
        supabase
          .from("products")
          .select("id, name, category, unit, unit_cost, current_stock, reapply_gdd")
          .eq("course_id", context.courseId)
          .eq("is_active", true)
          .order("category")
          .order("name"),
        supabase
          .from("courses")
          .select("sqft_greens, sqft_tees, sqft_fairways, sqft_rough")
          .eq("id", context.courseId)
          .single(),
      ]);
      setProducts(prods ?? []);
      if (course) {
        setCourseSqft({
          greens: course.sqft_greens ?? undefined,
          tees: course.sqft_tees ?? undefined,
          fairways: course.sqft_fairways ?? undefined,
          rough: course.sqft_rough ?? undefined,
        });
      }
    }
    load();
  }, []);

  const productsByCategory = PRODUCT_CATEGORIES.map((cat) => ({
    category: cat,
    products: products.filter((p) => p.category === cat),
  })).filter((g) => g.products.length > 0);

  function updateLine(index: number, patch: Partial<typeof emptyLine>) {
    setLines((prev) =>
      prev.map((l, i) => {
        if (i !== index) return l;
        let next = { ...l, ...patch };
        if ("cost" in patch) next.cost_per_1000 = "";
        if ("productId" in patch) {
          next.rate_unit = "";
          next.cost_per_1000 = "";
          const picked = products.find((p) => p.id === patch.productId);
          next.reapply_gdd = picked?.reapply_gdd != null ? String(picked.reapply_gdd) : "";
        }
        const rateChanged = "rate_per_1000" in patch || "rate_unit" in patch;
        if (rateChanged && next.productId) {
          const calculated = quantityFromRate(next.rate_per_1000, header.area_sqft, factorFor(next, products));
          if (calculated) next.quantity_used = calculated;
        }
        if ("productId" in patch || "quantity_used" in patch || rateChanged) {
          next = withRecomputedCost(next, products);
        }
        return next;
      })
    );
  }

  // Area treated changes for the whole tank mix at once, so every line
  // that has its own rate needs recomputing together — unlike updateLine,
  // which only ever touches the one line being edited.
  function handleAreaSqftChange(value: string) {
    setHeader((prev) => ({ ...prev, area_sqft: value }));
    setLines((prev) => prev.map((l) => scaledToArea(l, products, value)));
  }

  // Fills the form from a saved mix, sized to the area already entered (or
  // the mix's own area if none has been).
  function loadMix(mix: SavedMix | null) {
    setMixId(mix?.id ?? "");
    setError(null);
    if (!mix) {
      setLines([{ ...emptyLine }]);
      return;
    }
    const sqft = header.area_sqft || (mix.area_sqft ? String(mix.area_sqft) : "");
    if (!header.area_sqft && sqft) setHeader((prev) => ({ ...prev, area_sqft: sqft }));
    setLines(
      mix.lines.map((saved) => {
        const known = products.some((p) => p.id === saved.productId);
        const line = {
          ...emptyLine,
          productId: known ? saved.productId : "",
          // A product since removed from Inventory comes through by name.
          customName: known ? "" : saved.customName || saved.productName,
          category: saved.category as ProductCategory,
          target: saved.target,
          rei_hours: saved.rei_hours,
          n_lbs_per_1000: saved.n_lbs_per_1000,
          rate_per_1000: saved.rate_per_1000,
          rate_unit: known ? saved.rate_unit : "",
          reapply_gdd: saved.reapply_gdd,
          quantity_used: known ? saved.quantity_used : "",
          cost: saved.cost,
          cost_per_1000: saved.cost_per_1000,
        };
        // Priced from Inventory as it stands today, not as it was when saved.
        return withRecomputedCost(scaledToArea(line, products, sqft), products);
      })
    );
  }

  function linesForMix(): MixLine[] {
    const sqft = parseFloat(header.area_sqft);
    return lines
      .filter((l) => l.productId || l.customName)
      .map((l) => {
        const product = products.find((p) => p.id === l.productId);
        const derived = !l.rate_per_1000 && product && l.quantity_used && sqft > 0;
        return {
          productId: l.productId,
          productName: product?.name ?? l.customName,
          customName: l.customName,
          category: resolveCategory(l, products),
          target: l.target,
          rei_hours: l.rei_hours,
          n_lbs_per_1000: l.n_lbs_per_1000,
          rate_per_1000: derived ? String(Number(((Number(l.quantity_used) * 1000) / sqft).toFixed(6))) : l.rate_per_1000,
          rate_unit: derived ? "" : l.rate_unit,
          reapply_gdd: l.reapply_gdd,
          quantity_used: l.quantity_used,
          cost: l.cost,
          cost_per_1000: l.cost && sqft > 0 ? String((Number(l.cost) / sqft) * 1000) : l.cost_per_1000,
        };
      });
  }

  // Area picked changes -> auto-fill Area Sq Ft from Course Setup's stored
  // per-area size, same as a manual area_sqft edit would (reuses
  // handleAreaSqftChange's own recompute so any already-entered rates
  // recalculate too). Only overwrites area_sqft when we actually have a
  // stored value for that area — picking "Bunkers" or a custom area with
  // no sq ft on file leaves whatever the user already typed alone.
  function handleAreaChange(area: string) {
    setHeader((prev) => ({ ...prev, area }));
    const key = AREA_LABEL_TO_GRASS_TYPE_AREA[area];
    const stored = key ? courseSqft[key] : undefined;
    if (stored != null) handleAreaSqftChange(String(stored));
  }

  function addLine() {
    setLines((prev) => [...prev, { ...emptyLine, target: prev[prev.length - 1]?.target ?? "" }]);
  }

  function removeLine(index: number) {
    setLines((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== index) : prev));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!courseId || !header.area) return;

    const validLines = lines.filter((l) => l.productId || l.customName);
    if (validLines.length === 0) return;

    // Fertilizer lines need a rate; custom (not-in-directory) lines need an
    // explicit category since there's no linked product to infer it from.
    for (const l of validLines) {
      const category = resolveCategory(l, products);
      if (category === "fertilizer" && !l.n_lbs_per_1000) {
        setError("Enter an N (lbs/1000) rate for every fertilizer line.");
        return;
      }
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    const supabase = createClient();
    const appliedAt = header.applied_at ? new Date(header.applied_at) : new Date();
    const appliedAtIso = appliedAt.toISOString();
    const applicationDate = appliedAtIso.slice(0, 10);

    type Insert = { line: (typeof emptyLine); category: ProductCategory; product: Product | undefined };
    const resolved: Insert[] = validLines.map((l) => ({
      line: l,
      category: resolveCategory(l, products),
      product: products.find((p) => p.id === l.productId),
    }));

    const fertilizerLines = resolved.filter((r) => r.category === "fertilizer");
    const otherLines = resolved.filter((r) => r.category !== "fertilizer");

    try {
      const insertedRows: { id: string; table: "fertilizer_applications" | "pest_applications"; category: ProductCategory; cost: number | null; product: string; productId: string | null; quantityUsed: number | null }[] = [];

      if (fertilizerLines.length > 0) {
        const rows = fertilizerLines.map(({ line, product }) => ({
          course_id: courseId,
          zone: header.area,
          product: product ? product.name : line.customName,
          product_id: product ? product.id : null,
          n_lbs_per_1000: parseFloat(line.n_lbs_per_1000),
          cost: line.cost ? parseFloat(line.cost) : null,
          quantity_used: product && line.quantity_used ? parseFloat(line.quantity_used) : null,
          application_date: applicationDate,
          notes: header.notes || null,
          area_sqft: header.area_sqft ? parseFloat(header.area_sqft) : null,
          rate_per_1000: line.rate_per_1000 ? Number((parseFloat(line.rate_per_1000) * factorFor(line, products)).toFixed(6)) : null,
          ...(mixId ? { mix_id: mixId } : {}),
          reapply_gdd: line.reapply_gdd ? parseFloat(line.reapply_gdd) : null,
        }));
        const { data, error: insertError } = await supabase.from("fertilizer_applications").insert(rows).select();
        if (insertError) throw insertError;
        (data ?? []).forEach((row) =>
          insertedRows.push({
            id: row.id,
            table: "fertilizer_applications",
            category: "fertilizer",
            cost: row.cost,
            product: row.product,
            productId: row.product_id,
            quantityUsed: row.quantity_used,
          })
        );
      }

      if (otherLines.length > 0) {
        const rows = otherLines.map(({ line, category, product }) => ({
          course_id: courseId,
          applied_at: appliedAtIso,
          area: header.area,
          target: line.target || null,
          category,
          product: product ? product.name : line.customName,
          product_id: product ? product.id : null,
          rei_hours: line.rei_hours ? parseInt(line.rei_hours) : 0,
          cost: line.cost ? parseFloat(line.cost) : null,
          quantity_used: product && line.quantity_used ? parseFloat(line.quantity_used) : null,
          notes: header.notes || null,
          area_sqft: header.area_sqft ? parseFloat(header.area_sqft) : null,
          rate_per_1000: line.rate_per_1000 ? Number((parseFloat(line.rate_per_1000) * factorFor(line, products)).toFixed(6)) : null,
          ...(mixId ? { mix_id: mixId } : {}),
          reapply_gdd: line.reapply_gdd ? parseFloat(line.reapply_gdd) : null,
        }));
        const { data, error: insertError } = await supabase.from("pest_applications").insert(rows).select();
        if (insertError) throw insertError;
        (data ?? []).forEach((row) =>
          insertedRows.push({
            id: row.id,
            table: "pest_applications",
            category: row.category ?? "other",
            cost: row.cost,
            product: row.product,
            productId: row.product_id,
            quantityUsed: row.quantity_used,
          })
        );
      }

      // Stock decrement — best-effort, same pattern as every existing section.
      for (const row of insertedRows) {
        if (row.productId && row.quantityUsed) {
          const product = products.find((p) => p.id === row.productId);
          if (product) {
            const newStock = Number(product.current_stock) - row.quantityUsed;
            const { error: stockError } = await supabase.from("products").update({ current_stock: newStock }).eq("id", row.productId);
            if (!stockError) {
              setProducts((prev) => prev.map((p) => (p.id === row.productId ? { ...p, current_stock: newStock } : p)));
            }
          }
        }
      }

      // Budget expense — one call per row, category resolved per line rather
      // than a single hardcoded constant for the whole batch.
      for (const row of insertedRows) {
        if (row.cost) {
          try {
            await recordApplicationExpense({
              categoryName: CATEGORY_TO_BUDGET_NAME[row.category],
              amount: Number(row.cost),
              description: `${row.product} — ${header.area}`,
              expenseDate: applicationDate,
              source: row.table === "fertilizer_applications" ? "application_fertilizer" : "application_pest",
              fertilizerApplicationId: row.table === "fertilizer_applications" ? row.id : undefined,
              pestApplicationId: row.table === "pest_applications" ? row.id : undefined,
            });
          } catch (expenseError) {
            console.error("Failed to record application expense:", expenseError);
          }
        }
      }

      const categoryCounts = new Map<string, number>();
      for (const row of insertedRows) {
        categoryCounts.set(row.category, (categoryCounts.get(row.category) ?? 0) + 1);
      }
      const summary = Array.from(categoryCounts.entries())
        .map(([cat, n]) => `${n} to ${CATEGORY_LABEL[cat as ProductCategory]}`)
        .join(", ");
      setNotice(`Logged ${insertedRows.length} product${insertedRows.length === 1 ? "" : "s"} — ${summary}. Switch tabs to see it reflected.`);
      setHeader(emptyHeader);
      setLines([{ ...emptyLine }]);
      setMixId("");
      setOpen(false);
      onLogged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to log application.");
    }
    setSaving(false);
  }

  if (!courseId) return null;

  return (
    <div className="bg-white border-[1.5px] border-rule rounded-[10px] overflow-hidden shrink-0">
      <div className="flex items-center justify-between px-5 py-3.5">
        <div>
          <div className="font-serif text-base text-green-dark">Log Application</div>
          <div className="text-[11px] text-mist">One tank mix, any combination of products — each tracked to its own budget category.</div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Link
            href="/turf-health/import"
            className="px-3.5 py-1.5 border-[1.5px] border-rule text-ink text-xs font-semibold rounded-lg hover:border-green-mid transition-colors"
          >
            Import History
          </Link>
          {!open && (
            <button
              onClick={() => setOpen(true)}
              title="Log a saved mix, or build one and save it"
              className="px-3.5 py-1.5 border-[1.5px] border-green-mid text-green-dark text-xs font-semibold rounded-lg hover:bg-green-pale transition-colors"
            >
              Custom Mix
            </button>
          )}
          <button
            onClick={() => setOpen((v) => !v)}
            className="px-3.5 py-1.5 bg-green-mid text-white text-xs font-semibold rounded-lg hover:bg-green-dark transition-colors"
          >
            {open ? "Cancel" : "+ Log Application"}
          </button>
        </div>
      </div>

      {notice && (
        <div className="mx-5 mb-3.5 bg-green-pale border-[1.5px] border-green-mid/40 rounded-lg px-4 py-2 text-xs text-green-dark">{notice}</div>
      )}

      {open && (
        <form onSubmit={handleSubmit} className="flex flex-col gap-3 px-5 pb-4 pt-1 border-t-[1.5px] border-rule bg-chalk">
          {error && (
            <div className="bg-red/5 border-[1.5px] border-red/40 rounded-lg px-4 py-2 text-xs text-red">{error}</div>
          )}
          <MixBar
            courseId={courseId}
            selectedId={mixId}
            currentLines={linesForMix}
            areaSqft={header.area_sqft}
            onPick={loadMix}
            onSelect={setMixId}
          />
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Area</label>
              <select
                required
                value={header.area}
                onChange={(e) => handleAreaChange(e.target.value)}
                className="w-36 px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
              >
                <option value="" disabled>
                  Select area
                </option>
                {COURSE_AREAS.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Area Sq Ft</label>
              <input
                type="number"
                min="0"
                value={header.area_sqft}
                onChange={(e) => handleAreaSqftChange(e.target.value)}
                placeholder="e.g. 5000"
                title="How much of the area you're actually treating today — enter a rate per product line below to auto-calculate its amount"
                className="w-28 px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Applied At</label>
              <input
                type="datetime-local"
                value={header.applied_at}
                onChange={(e) => setHeader({ ...header, applied_at: e.target.value })}
                placeholder={toLocalDatetimeInput(new Date())}
                className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
              />
            </div>
            <div className="flex flex-col gap-1.5 flex-1 min-w-[140px]">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Notes</label>
              <input
                type="text"
                value={header.notes}
                onChange={(e) => setHeader({ ...header, notes: e.target.value })}
                placeholder="Full course, spring program"
                className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid focus:ring-2 focus:ring-green-mid/10"
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label className="text-[11px] font-semibold uppercase tracking-wide">
              Products <span className="text-mist font-normal normal-case">— log a tank mix in one pass, any combination of categories</span>
            </label>
            {lines.map((line, i) => {
              const linkedProduct = products.find((p) => p.id === line.productId);
              const category = resolveCategory(line, products);
              return (
                <div key={i} className="flex flex-wrap items-end gap-2 pb-2 border-b border-rule/60 last:border-0">
                  <select
                    value={line.productId}
                    onChange={(e) => updateLine(i, { productId: e.target.value })}
                    className="w-44 px-2 py-1.5 border-[1.5px] border-rule rounded text-xs outline-none focus:border-green-mid"
                  >
                    <option value="">— Custom / not in directory —</option>
                    {productsByCategory.map((g) => (
                      <optgroup key={g.category} label={CATEGORY_LABEL[g.category]}>
                        {g.products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                  {!line.productId && (
                    <>
                      <input
                        required
                        value={line.customName}
                        onChange={(e) => updateLine(i, { customName: e.target.value })}
                        placeholder="Product name"
                        className="w-32 px-2 py-1.5 border-[1.5px] border-rule rounded text-xs outline-none focus:border-green-mid"
                      />
                      <select
                        value={line.category}
                        onChange={(e) => updateLine(i, { category: e.target.value as ProductCategory })}
                        className="px-2 py-1.5 border-[1.5px] border-rule rounded text-xs outline-none focus:border-green-mid"
                        title="Not in the product directory — pick its category so it's tracked and budgeted correctly"
                      >
                        {PRODUCT_CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {CATEGORY_LABEL[c]}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                  {category !== "fertilizer" && (
                    <input
                      value={line.target}
                      onChange={(e) => updateLine(i, { target: e.target.value })}
                      placeholder="Target (optional)"
                      className="w-32 px-2 py-1.5 border-[1.5px] border-rule rounded text-xs outline-none focus:border-green-mid"
                    />
                  )}
                  <input
                    type="number"
                    value={line.rei_hours}
                    onChange={(e) => updateLine(i, { rei_hours: e.target.value })}
                    placeholder="REI hrs"
                    className="w-20 px-2 py-1.5 border-[1.5px] border-rule rounded text-xs outline-none focus:border-green-mid"
                  />
                  {category === "fertilizer" && (
                    <input
                      type="number"
                      step="0.001"
                      required
                      value={line.n_lbs_per_1000}
                      onChange={(e) => updateLine(i, { n_lbs_per_1000: e.target.value })}
                      placeholder="N lbs/M"
                      className="w-24 px-2 py-1.5 border-[1.5px] border-rule rounded text-xs outline-none focus:border-green-mid"
                    />
                  )}
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={line.rate_per_1000}
                      onChange={(e) => updateLine(i, { rate_per_1000: e.target.value })}
                      placeholder="Rate /M"
                      title="Rate from the product label, per 1000 sq ft — with Area Sq Ft it calculates the amount"
                      className="w-20 px-2 py-1.5 border-[1.5px] border-rule rounded text-xs outline-none focus:border-green-mid"
                    />
                    {linkedProduct && rateUnitsFor(linkedProduct.unit).length > 1 ? (
                      <select
                        value={line.rate_unit || linkedProduct.unit}
                        onChange={(e) => updateLine(i, { rate_unit: e.target.value })}
                        className="px-1 py-1.5 border-[1.5px] border-rule rounded text-xs outline-none focus:border-green-mid"
                        aria-label="Rate unit"
                      >
                        {rateUnitsFor(linkedProduct.unit).map((u) => (
                          <option key={u} value={u}>
                            {u}/M
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-[10px] text-mist">{linkedProduct ? `${linkedProduct.unit}/M` : "/M"}</span>
                    )}
                  </div>
                  {linkedProduct && (
                    <QuantityInput
                      value={line.quantity_used}
                      onChange={(v) => updateLine(i, { quantity_used: v })}
                      unit={linkedProduct.unit}
                      title={`Deducted from stock (currently ${Number(Number(linkedProduct.current_stock).toFixed(2))} ${linkedProduct.unit})`}
                      className="w-32"
                    />
                  )}
                  <CurrencyInput
                    value={line.cost}
                    onChange={(v) => updateLine(i, { cost: v })}
                    compact
                    className="w-24"
                  />
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={line.reapply_gdd}
                    onChange={(e) => updateLine(i, { reapply_gdd: e.target.value })}
                    placeholder="Reapply GDD"
                    title="Growing degree days (base 50°F) until this is due again for this area — starts the reapplication countdown. Leave blank for none."
                    className="w-24 px-2 py-1.5 border-[1.5px] border-rule rounded text-xs outline-none focus:border-green-mid"
                  />
                  {lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeLine(i)}
                      className="text-mist text-xs font-semibold hover:text-red"
                    >
                      Remove
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              onClick={addLine}
              className="self-start text-xs font-semibold text-green-mid hover:text-green-dark"
            >
              + Add Product
            </button>
            {lines.some((l) => l.cost) && (
              <div className="text-sm font-semibold text-green-dark">
                Total cost per application: ${lines.reduce((sum, l) => sum + (Number(l.cost) || 0), 0).toFixed(2)}
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="self-start px-4 py-2 bg-green-mid text-white text-sm font-semibold rounded-lg hover:bg-green-dark transition-colors disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save"}
          </button>
        </form>
      )}
    </div>
  );
}
