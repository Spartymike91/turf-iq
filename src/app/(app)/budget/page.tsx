"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { resolveCourseIdClient } from "@/lib/supabase/course-context";
import StatChip from "@/components/ui/StatChip";
import PinGate from "@/components/PinGate";
import { getSelectableFiscalYears } from "@/lib/fiscalYears";
import type { ReportData } from "@/lib/monthlyReport";
import { formatMinutes } from "@/lib/taskDuration";

interface MonthlyReport {
  id: string;
  period_start: string;
  period_end: string;
  generated_at: string;
  generated_by: "auto" | "manual";
  data: ReportData;
  ai_narrative: string | null;
}

interface LaborReportRow {
  taskId: string;
  date: string;
  employeeName: string;
  taskName: string;
  category: string | null;
  targetMinutes: number | null;
  actualMinutes: number;
  varianceMinutes: number | null;
  variancePct: number | null;
  cost: number | null;
}

interface LaborReport {
  startDate: string;
  endDate: string;
  rows: LaborReportRow[];
  totals: {
    taskCount: number;
    targetMinutes: number;
    actualMinutes: number;
    varianceMinutes: number;
    cost: number;
  };
  nonBillable: { employeeName: string; minutes: number; cost: number }[];
  nonBillableTotalCost: number;
}

interface TaskTimeReportRow {
  taskName: string;
  count: number;
  totalActualMinutes: number;
  avgActualMinutes: number;
  totalTargetMinutes: number | null;
  avgTargetMinutes: number | null;
}

interface TaskTimeReport {
  startDate: string;
  endDate: string;
  rows: TaskTimeReportRow[];
  totals: { taskCount: number; totalActualMinutes: number };
}

function lastMonthRange() {
  const now = new Date();
  const firstOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastMonthEnd = new Date(firstOfThisMonth.getTime() - 86400000);
  const lastMonthStart = new Date(lastMonthEnd.getFullYear(), lastMonthEnd.getMonth(), 1);
  const toStr = (d: Date) => d.toISOString().slice(0, 10);
  return { start: toStr(lastMonthStart), end: toStr(lastMonthEnd) };
}

// Task Time Report defaults to year-to-date rather than last month — Robert's
// own framing was "at end of year be able to see they spent X hours mowing
// fairways," an accumulating-all-year view, not a single-month snapshot.
function yearToDateRange() {
  const now = new Date();
  const toStr = (d: Date) => d.toISOString().slice(0, 10);
  return { start: toStr(new Date(now.getFullYear(), 0, 1)), end: toStr(now) };
}

interface BudgetCategory {
  id: string;
  course_id: string;
  name: string;
  fiscal_year: number;
  annual_budget: number;
}

interface Expense {
  id: string;
  course_id: string;
  category_id: string;
  amount: number;
  description: string | null;
  expense_date: string;
  source: "manual" | "task_labor" | "task_materials" | "application_fertilizer" | "application_pest" | "non_billable_labor";
}

const SOURCE_TAG: Record<Expense["source"], { label: string; className: string } | null> = {
  manual: null,
  task_labor: { label: "AUTO: LABOR", className: "bg-blue/10 text-blue" },
  task_materials: { label: "AUTO: MATERIALS", className: "bg-amber/10 text-[#92400e]" },
  application_fertilizer: { label: "AUTO: FERTILIZER", className: "bg-green-pale text-green-mid" },
  application_pest: { label: "AUTO: PEST/WEED", className: "bg-green-pale text-green-mid" },
  non_billable_labor: { label: "AUTO: NON-BILLABLE", className: "bg-amber/10 text-[#92400e]" },
};

function fmtMoney(n: number) {
  const formatted = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return n < 0 ? `-$${formatted}` : `$${formatted}`;
}

const emptyCategoryForm = { name: "", annual_budget: "" };
const emptyExpenseForm = { category_id: "", amount: "", description: "", expense_date: "" };

export default function BudgetPage() {
  return (
    <PinGate>
      <BudgetPageInner />
    </PinGate>
  );
}

function BudgetPageInner() {
  const [fiscalYear, setFiscalYear] = useState(new Date().getFullYear());

  const [courseId, setCourseId] = useState<string | null>(null);
  const [courseName, setCourseName] = useState("");
  const [categories, setCategories] = useState<BudgetCategory[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [showAddCategory, setShowAddCategory] = useState(false);
  const [addCategoryForm, setAddCategoryForm] = useState(emptyCategoryForm);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editCategoryForm, setEditCategoryForm] = useState(emptyCategoryForm);

  const [showAddExpense, setShowAddExpense] = useState(false);
  // The category table and expense log get long; both start collapsed so
  // the reports below are one short scroll away.
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [expensesOpen, setExpensesOpen] = useState(false);
  const [addExpenseForm, setAddExpenseForm] = useState(emptyExpenseForm);

  const [myRole, setMyRole] = useState<string | null>(null);
  const isManager = myRole === "owner" || myRole === "superintendent";

  const [reportType, setReportType] = useState<"monthly" | "labor" | "taskTime">("monthly");
  const [reportTypeMenuOpen, setReportTypeMenuOpen] = useState(false);
  const reportTypeMenuRef = useRef<HTMLDivElement>(null);

  const [reports, setReports] = useState<MonthlyReport[]>([]);
  const [reportRange, setReportRange] = useState(lastMonthRange());
  const [generatingReport, setGeneratingReport] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [expandedReportId, setExpandedReportId] = useState<string | null>(null);

  const [laborRange, setLaborRange] = useState(lastMonthRange());
  const [laborReport, setLaborReport] = useState<LaborReport | null>(null);
  const [generatingLaborReport, setGeneratingLaborReport] = useState(false);
  const [laborReportError, setLaborReportError] = useState<string | null>(null);

  const [taskTimeRange, setTaskTimeRange] = useState(yearToDateRange());
  const [taskTimeReport, setTaskTimeReport] = useState<TaskTimeReport | null>(null);
  const [generatingTaskTimeReport, setGeneratingTaskTimeReport] = useState(false);
  const [taskTimeReportError, setTaskTimeReportError] = useState<string | null>(null);

  useEffect(() => {
    if (!reportTypeMenuOpen) return;
    function handleClickOutside(e: MouseEvent) {
      if (reportTypeMenuRef.current && !reportTypeMenuRef.current.contains(e.target as Node)) {
        setReportTypeMenuOpen(false);
      }
    }
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") setReportTypeMenuOpen(false);
    }
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [reportTypeMenuOpen]);

  useEffect(() => {
    async function load() {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const context = await resolveCourseIdClient(supabase);

      if (!context) {
        setChecking(false);
        return;
      }

      setCourseId(context.courseId);

      // None of these five depend on each other — fetch concurrently.
      const [{ data: course }, { data: cats }, { data: exp }, { data: reportRows }, membershipResult] = await Promise.all([
        supabase.from("courses").select("name").eq("id", context.courseId).single(),
        supabase
          .from("budget_categories")
          .select("*")
          .eq("course_id", context.courseId)
          .eq("fiscal_year", fiscalYear)
          .order("name"),
        supabase
          .from("expenses")
          .select("*")
          .eq("course_id", context.courseId)
          .gte("expense_date", `${fiscalYear}-01-01`)
          .lte("expense_date", `${fiscalYear}-12-31`)
          .order("expense_date", { ascending: false }),
        supabase
          .from("monthly_reports")
          .select("*")
          .eq("course_id", context.courseId)
          .order("generated_at", { ascending: false }),
        user
          ? supabase.from("course_members").select("role").eq("user_id", user.id).eq("course_id", context.courseId).maybeSingle()
          : Promise.resolve({ data: null }),
      ]);

      setCourseName(course?.name ?? "");
      setCategories(cats ?? []);
      setExpenses(exp ?? []);
      setReports(reportRows ?? []);
      setMyRole(context.isAdminView ? "owner" : (membershipResult.data?.role ?? null));
      setChecking(false);
    }
    load();
  }, [fiscalYear]);

  const spentByCategory = useMemo(() => {
    const map: Record<string, number> = {};
    for (const e of expenses) {
      map[e.category_id] = (map[e.category_id] ?? 0) + Number(e.amount);
    }
    return map;
  }, [expenses]);

  const stats = useMemo(() => {
    const annualBudget = categories.reduce((sum, c) => sum + Number(c.annual_budget), 0);
    const ytdSpent = expenses.reduce((sum, e) => sum + Number(e.amount), 0);
    const remaining = annualBudget - ytdSpent;
    const overBudget = categories.filter(
      (c) => (spentByCategory[c.id] ?? 0) > Number(c.annual_budget)
    ).length;
    return { annualBudget, ytdSpent, remaining, overBudget };
  }, [categories, expenses, spentByCategory]);

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!courseId || !addCategoryForm.name || !addCategoryForm.annual_budget) return;
    setSaving(true);
    setError(null);
    const supabase = createClient();
    const { data, error: insertError } = await supabase
      .from("budget_categories")
      .insert({
        course_id: courseId,
        name: addCategoryForm.name,
        fiscal_year: fiscalYear,
        annual_budget: parseFloat(addCategoryForm.annual_budget),
      })
      .select()
      .single();

    if (insertError) {
      setError(insertError.message);
    } else if (data) {
      setCategories((prev) => [...prev, data].sort((a, b) => a.name.localeCompare(b.name)));
      setAddCategoryForm(emptyCategoryForm);
      setShowAddCategory(false);
    }
    setSaving(false);
  }

  function startEditCategory(cat: BudgetCategory) {
    setEditingCategoryId(cat.id);
    setEditCategoryForm({ name: cat.name, annual_budget: String(cat.annual_budget) });
  }

  async function handleSaveCategory(id: string) {
    setSaving(true);
    setError(null);
    const supabase = createClient();
    const { data, error: updateError } = await supabase
      .from("budget_categories")
      .update({
        name: editCategoryForm.name,
        annual_budget: parseFloat(editCategoryForm.annual_budget),
      })
      .eq("id", id)
      .select()
      .single();

    if (updateError) {
      setError(updateError.message);
    } else if (data) {
      setCategories((prev) =>
        prev.map((c) => (c.id === id ? data : c)).sort((a, b) => a.name.localeCompare(b.name))
      );
      setEditingCategoryId(null);
    }
    setSaving(false);
  }

  async function handleDeleteCategory(id: string) {
    const supabase = createClient();
    const { error: deleteError } = await supabase.from("budget_categories").delete().eq("id", id);
    if (!deleteError) {
      setCategories((prev) => prev.filter((c) => c.id !== id));
      setExpenses((prev) => prev.filter((e) => e.category_id !== id));
    }
  }

  async function handleAddExpense(e: React.FormEvent) {
    e.preventDefault();
    if (!courseId || !addExpenseForm.category_id || !addExpenseForm.amount || !addExpenseForm.expense_date) return;
    setSaving(true);
    setError(null);
    const supabase = createClient();
    const { data, error: insertError } = await supabase
      .from("expenses")
      .insert({
        course_id: courseId,
        category_id: addExpenseForm.category_id,
        amount: parseFloat(addExpenseForm.amount),
        description: addExpenseForm.description || null,
        expense_date: addExpenseForm.expense_date,
      })
      .select()
      .single();

    if (insertError) {
      setError(insertError.message);
    } else if (data) {
      setExpenses((prev) =>
        [...prev, data].sort((a, b) => b.expense_date.localeCompare(a.expense_date))
      );
      setAddExpenseForm(emptyExpenseForm);
      setShowAddExpense(false);
    }
    setSaving(false);
  }

  async function handleDeleteExpense(id: string) {
    const supabase = createClient();
    const { error: deleteError } = await supabase.from("expenses").delete().eq("id", id);
    if (!deleteError) {
      setExpenses((prev) => prev.filter((e) => e.id !== id));
    }
  }

  async function handleGenerateReport() {
    setGeneratingReport(true);
    setReportError(null);
    try {
      const res = await fetch("/api/reports/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start_date: reportRange.start, end_date: reportRange.end }),
      });
      const data = await res.json();
      if (!res.ok) {
        setReportError(data.error ?? "Could not generate report.");
      } else {
        setReports((prev) => [data.report, ...prev]);
        setExpandedReportId(data.report.id);
      }
    } catch {
      setReportError("Could not generate report.");
    }
    setGeneratingReport(false);
  }

  async function handleGenerateLaborReport() {
    setGeneratingLaborReport(true);
    setLaborReportError(null);
    try {
      const res = await fetch(`/api/reports/labor?start=${laborRange.start}&end=${laborRange.end}`);
      const data = await res.json();
      if (!res.ok) {
        setLaborReportError(data.error ?? "Could not generate report.");
        setLaborReport(null);
      } else {
        setLaborReport(data);
      }
    } catch {
      setLaborReportError("Could not generate report.");
      setLaborReport(null);
    }
    setGeneratingLaborReport(false);
  }

  async function handleGenerateTaskTimeReport() {
    setGeneratingTaskTimeReport(true);
    setTaskTimeReportError(null);
    try {
      const res = await fetch(`/api/reports/task-time?start=${taskTimeRange.start}&end=${taskTimeRange.end}`);
      const data = await res.json();
      if (!res.ok) {
        setTaskTimeReportError(data.error ?? "Could not generate report.");
        setTaskTimeReport(null);
      } else {
        setTaskTimeReport(data);
      }
    } catch {
      setTaskTimeReportError("Could not generate report.");
      setTaskTimeReport(null);
    }
    setGeneratingTaskTimeReport(false);
  }

  if (checking) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-mist">Loading...</div>
      </div>
    );
  }

  if (!courseId) {
    return (
      <div className="bg-white border-[1.5px] border-rule rounded-[10px] p-6 text-center">
        <div className="font-serif text-xl text-green-dark mb-2">No course found</div>
        <div className="text-sm text-mist">Set up your course profile before tracking budget.</div>
      </div>
    );
  }

  return (
    <>
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-widest text-green-forest mb-1">
            Budget & Reporting
          </div>
          <div className="font-serif text-2xl text-green-dark">Financial Overview</div>
          <div className="text-[13px] text-mist mt-1">
            {courseName} · FY {fiscalYear}
          </div>
        </div>
        <select
          value={fiscalYear}
          onChange={(e) => setFiscalYear(Number(e.target.value))}
          className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
        >
          {getSelectableFiscalYears().map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatChip
          label="Annual Budget"
          value={fmtMoney(stats.annualBudget)}
          sub={`Fiscal Year ${fiscalYear}`}
          valueColor="#1a3a2a"
        />
        <StatChip
          label="YTD Spent"
          value={fmtMoney(stats.ytdSpent)}
          sub={
            stats.annualBudget > 0
              ? `${((stats.ytdSpent / stats.annualBudget) * 100).toFixed(0)}% of annual budget`
              : "No budget set"
          }
        />
        <StatChip
          label="Remaining"
          value={fmtMoney(stats.remaining)}
          sub="Annual budget minus YTD spend"
          valueColor={stats.remaining < 0 ? "#dc2626" : "#2d6a4f"}
        />
        <StatChip
          label="Categories Over Budget"
          value={String(stats.overBudget)}
          sub={`of ${categories.length} categories`}
          tag={stats.overBudget > 0 ? "Review needed" : "On track"}
          tagColor={stats.overBudget > 0 ? "warn" : "ok"}
        />
      </div>

      <div className="bg-white border-[1.5px] border-rule rounded-[10px] overflow-hidden shrink-0">
        <div className={`flex items-center justify-between px-5 py-4 ${categoriesOpen || showAddCategory ? "border-b-[1.5px] border-rule" : ""}`}>
          <button
            type="button"
            onClick={() => setCategoriesOpen((v) => !v)}
            aria-expanded={categoriesOpen}
            className="flex items-center gap-2.5 text-left group"
          >
            <span
              aria-hidden="true"
              className="w-6 h-6 flex items-center justify-center rounded-md border-[1.5px] border-rule text-green-dark font-mono text-sm leading-none group-hover:border-green-mid"
            >
              {categoriesOpen ? "\u2212" : "+"}
            </span>
            <span className="font-serif text-lg text-green-dark">Budget by Category</span>
            <span className="text-xs text-mist">
              {categories.length} {categories.length === 1 ? "category" : "categories"}
              {categoriesOpen ? "" : " \u00b7 click to show"}
            </span>
          </button>
          <button
            onClick={() => {
              setCategoriesOpen(true);
              setShowAddCategory((v) => !v);
            }}
            className="px-3.5 py-1.5 bg-green-mid text-white text-xs font-semibold rounded-lg hover:bg-green-dark transition-colors"
          >
            {showAddCategory ? "Cancel" : "+ Add Category"}
          </button>
        </div>

        {showAddCategory && (
          <form
            onSubmit={handleAddCategory}
            className="flex flex-wrap items-end gap-3 px-5 py-4 border-b-[1.5px] border-rule bg-chalk"
          >
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Category</label>
              <input
                type="text"
                required
                value={addCategoryForm.name}
                onChange={(e) => setAddCategoryForm({ ...addCategoryForm, name: e.target.value })}
                placeholder="Chemical"
                className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid focus:ring-2 focus:ring-green-mid/10"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Annual Budget</label>
              <input
                type="number"
                step="0.01"
                required
                value={addCategoryForm.annual_budget}
                onChange={(e) =>
                  setAddCategoryForm({ ...addCategoryForm, annual_budget: e.target.value })
                }
                placeholder="46000"
                className="w-32 px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid focus:ring-2 focus:ring-green-mid/10"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 bg-green-mid text-white text-sm font-semibold rounded-lg hover:bg-green-dark transition-colors disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save"}
            </button>
          </form>
        )}

        {error && <div className="px-5 py-2 text-xs text-red bg-red/5">{error}</div>}

        {!categoriesOpen ? null : categories.length === 0 ? (
          <div className="p-10 text-center">
            <div className="text-4xl mb-3">📊</div>
            <div className="text-sm text-mist">
              No budget categories yet for FY {fiscalYear}. Add your first category above.
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
            <thead>
              <tr className="text-[10px] font-mono uppercase tracking-wider text-mist border-b border-rule">
                <th className="text-left px-5 py-2.5 font-medium">Category</th>
                <th className="text-left px-3 py-2.5 font-medium">Annual Budget</th>
                <th className="text-left px-3 py-2.5 font-medium">Spent</th>
                <th className="text-left px-3 py-2.5 font-medium">Remaining</th>
                <th className="text-left px-3 py-2.5 font-medium">% Used</th>
                <th className="text-left px-3 py-2.5 font-medium">Status</th>
                <th className="text-right px-5 py-2.5 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {categories.map((cat) => {
                const spent = spentByCategory[cat.id] ?? 0;
                const budget = Number(cat.annual_budget);
                const pctUsed = budget > 0 ? (spent / budget) * 100 : 0;
                const isOver = spent > budget;
                const isNear = !isOver && pctUsed >= 85;

                return (
                  <tr key={cat.id} className="border-b border-rule last:border-0">
                    {editingCategoryId === cat.id ? (
                      <>
                        <td className="px-5 py-2.5">
                          <input
                            value={editCategoryForm.name}
                            onChange={(e) =>
                              setEditCategoryForm({ ...editCategoryForm, name: e.target.value })
                            }
                            className="px-2 py-1 border-[1.5px] border-rule rounded text-sm w-full outline-none focus:border-green-mid"
                          />
                        </td>
                        <td className="px-3 py-2.5">
                          <input
                            type="number"
                            step="0.01"
                            value={editCategoryForm.annual_budget}
                            onChange={(e) =>
                              setEditCategoryForm({
                                ...editCategoryForm,
                                annual_budget: e.target.value,
                              })
                            }
                            className="px-2 py-1 border-[1.5px] border-rule rounded text-sm w-28 outline-none focus:border-green-mid"
                          />
                        </td>
                        <td className="px-3 py-2.5 text-mist">{fmtMoney(spent)}</td>
                        <td className="px-3 py-2.5" colSpan={2} />
                        <td className="px-3 py-2.5" />
                        <td className="px-5 py-2.5 text-right whitespace-nowrap">
                          <button
                            onClick={() => handleSaveCategory(cat.id)}
                            disabled={saving}
                            className="text-green-mid text-xs font-semibold hover:text-green-dark mr-3"
                          >
                            Save
                          </button>
                          <button
                            onClick={() => setEditingCategoryId(null)}
                            className="text-mist text-xs font-semibold hover:text-ink"
                          >
                            Cancel
                          </button>
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="px-5 py-2.5 font-medium">{cat.name}</td>
                        <td className="px-3 py-2.5 font-mono">{fmtMoney(budget)}</td>
                        <td className="px-3 py-2.5 font-mono">{fmtMoney(spent)}</td>
                        <td
                          className="px-3 py-2.5 font-mono"
                          style={{ color: budget - spent < 0 ? "#dc2626" : undefined }}
                        >
                          {fmtMoney(budget - spent)}
                        </td>
                        <td className="px-3 py-2.5 font-mono">{pctUsed.toFixed(0)}%</td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`text-[10px] font-bold px-1.5 py-0.5 rounded font-mono ${
                              isOver
                                ? "bg-red/10 text-red"
                                : isNear
                                ? "bg-amber/10 text-[#92400e]"
                                : "bg-green-pale text-green-mid"
                            }`}
                          >
                            {isOver ? "OVER BUDGET" : isNear ? "NEAR LIMIT" : "ON TRACK"}
                          </span>
                        </td>
                        <td className="px-5 py-2.5 text-right whitespace-nowrap">
                          <button
                            onClick={() => startEditCategory(cat)}
                            className="text-mist text-xs font-semibold hover:text-green-dark mr-3"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => handleDeleteCategory(cat.id)}
                            className="text-mist text-xs font-semibold hover:text-red"
                          >
                            Delete
                          </button>
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
      </div>

      <div className="bg-white border-[1.5px] border-rule rounded-[10px] overflow-hidden shrink-0">
        <div className={`flex items-center justify-between px-5 py-4 ${expensesOpen ? "border-b-[1.5px] border-rule" : ""}`}>
          <button
            type="button"
            onClick={() => setExpensesOpen((v) => !v)}
            aria-expanded={expensesOpen}
            className="flex items-center gap-2.5 text-left group"
          >
            <span
              aria-hidden="true"
              className="w-6 h-6 flex items-center justify-center rounded-md border-[1.5px] border-rule text-green-dark font-mono text-sm leading-none group-hover:border-green-mid"
            >
              {expensesOpen ? "\u2212" : "+"}
            </span>
            <span className="font-serif text-lg text-green-dark">Expense Log</span>
            <span className="text-xs text-mist">
              {expenses.length} {expenses.length === 1 ? "entry" : "entries"}
              {expensesOpen ? "" : " \u00b7 click to show"}
            </span>
          </button>
          <button
            onClick={() => {
              setExpensesOpen(true);
              setShowAddExpense((v) => !v);
            }}
            disabled={categories.length === 0}
            className="px-3.5 py-1.5 bg-green-mid text-white text-xs font-semibold rounded-lg hover:bg-green-dark transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {showAddExpense ? "Cancel" : "+ Log Expense"}
          </button>
        </div>

        {!expensesOpen ? null : categories.length === 0 ? (
          <div className="p-10 text-center">
            <div className="text-sm text-mist">Add a budget category before logging expenses.</div>
          </div>
        ) : (
          <>
            {showAddExpense && (
              <form
                onSubmit={handleAddExpense}
                className="flex flex-wrap items-end gap-3 px-5 py-4 border-b-[1.5px] border-rule bg-chalk"
              >
                <div className="flex flex-col gap-1.5">
                  <label className="text-[11px] font-semibold uppercase tracking-wide">Category</label>
                  <select
                    required
                    value={addExpenseForm.category_id}
                    onChange={(e) =>
                      setAddExpenseForm({ ...addExpenseForm, category_id: e.target.value })
                    }
                    className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
                  >
                    <option value="">Select...</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-[11px] font-semibold uppercase tracking-wide">Amount</label>
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={addExpenseForm.amount}
                    onChange={(e) => setAddExpenseForm({ ...addExpenseForm, amount: e.target.value })}
                    placeholder="1250.00"
                    className="w-28 px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid focus:ring-2 focus:ring-green-mid/10"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label className="text-[11px] font-semibold uppercase tracking-wide">Date</label>
                  <input
                    type="date"
                    required
                    value={addExpenseForm.expense_date}
                    onChange={(e) =>
                      setAddExpenseForm({ ...addExpenseForm, expense_date: e.target.value })
                    }
                    className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
                  />
                </div>
                <div className="flex flex-col gap-1.5 flex-1 min-w-[160px]">
                  <label className="text-[11px] font-semibold uppercase tracking-wide">
                    Description
                  </label>
                  <input
                    type="text"
                    value={addExpenseForm.description}
                    onChange={(e) =>
                      setAddExpenseForm({ ...addExpenseForm, description: e.target.value })
                    }
                    placeholder="Velista fungicide application"
                    className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid focus:ring-2 focus:ring-green-mid/10"
                  />
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 bg-green-mid text-white text-sm font-semibold rounded-lg hover:bg-green-dark transition-colors disabled:opacity-50"
                >
                  {saving ? "Saving..." : "Save"}
                </button>
              </form>
            )}

            {expenses.length === 0 ? (
              <div className="p-10 text-center">
                <div className="text-sm text-mist">No expenses logged yet for FY {fiscalYear}.</div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm whitespace-nowrap">
                <thead>
                  <tr className="text-[10px] font-mono uppercase tracking-wider text-mist border-b border-rule">
                    <th className="text-left px-5 py-2.5 font-medium">Date</th>
                    <th className="text-left px-3 py-2.5 font-medium">Category</th>
                    <th className="text-left px-3 py-2.5 font-medium">Description</th>
                    <th className="text-left px-3 py-2.5 font-medium">Amount</th>
                    <th className="text-right px-5 py-2.5 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {expenses.map((exp) => (
                    <tr key={exp.id} className="border-b border-rule last:border-0">
                      <td className="px-5 py-2.5 text-mist">{exp.expense_date}</td>
                      <td className="px-3 py-2.5">
                        {categories.find((c) => c.id === exp.category_id)?.name ?? "—"}
                      </td>
                      <td className="px-3 py-2.5 text-mist">
                        {exp.description || "—"}
                        {SOURCE_TAG[exp.source] && (
                          <span
                            className={`ml-2 text-[9px] font-bold px-1.5 py-0.5 rounded font-mono ${SOURCE_TAG[exp.source]!.className}`}
                          >
                            {SOURCE_TAG[exp.source]!.label}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono">{fmtMoney(Number(exp.amount))}</td>
                      <td className="px-5 py-2.5 text-right">
                        <button
                          onClick={() => handleDeleteExpense(exp.id)}
                          className="text-mist text-xs font-semibold hover:text-red"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </>
        )}
      </div>

      <style>{`
        @media print {
          header, .no-print { display: none !important; }
        }
      `}</style>

      <div className="bg-white border-[1.5px] border-rule rounded-[10px] overflow-hidden shrink-0">
        <div className="flex items-center justify-between px-5 py-4 border-b-[1.5px] border-rule no-print">
          <div>
            <div className="font-serif text-lg text-green-dark">
              {reportType === "monthly" ? "Monthly Reports" : reportType === "labor" ? "Labor Report" : "Task Time Report"}
            </div>
            <div className="text-[11px] text-mist mt-0.5">
              {reportType === "monthly"
                ? "Auto-generates on the 1st of every month · or generate one now for any date range"
                : reportType === "labor"
                  ? "Target vs. actual duration and labor cost by employee, for any date range"
                  : "Average and total time per task, accumulated across a date range — where the hours actually go"}
            </div>
          </div>
          <div className="relative" ref={reportTypeMenuRef}>
            <button
              onClick={() => setReportTypeMenuOpen((v) => !v)}
              className="flex items-center gap-1.5 px-3.5 py-2 border-[1.5px] border-rule rounded-lg text-sm font-semibold hover:border-green-mid transition-colors"
            >
              Reports
              <span className="text-[9px] opacity-70">▾</span>
            </button>
            {reportTypeMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-52 bg-white border-[1.5px] border-rule rounded-lg shadow-lg overflow-hidden z-10">
                <button
                  onClick={() => {
                    setReportType("monthly");
                    setReportTypeMenuOpen(false);
                  }}
                  className={`w-full text-left px-3.5 py-2.5 text-sm hover:bg-chalk transition-colors ${
                    reportType === "monthly" ? "text-green-dark font-semibold" : "text-ink"
                  }`}
                >
                  📅 Monthly Report
                </button>
                {isManager && (
                  <button
                    onClick={() => {
                      setReportType("labor");
                      setReportTypeMenuOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2.5 text-sm hover:bg-chalk transition-colors border-t border-rule ${
                      reportType === "labor" ? "text-green-dark font-semibold" : "text-ink"
                    }`}
                  >
                    👷 Labor Report
                  </button>
                )}
                {isManager && (
                  <button
                    onClick={() => {
                      setReportType("taskTime");
                      setReportTypeMenuOpen(false);
                    }}
                    className={`w-full text-left px-3.5 py-2.5 text-sm hover:bg-chalk transition-colors border-t border-rule ${
                      reportType === "taskTime" ? "text-green-dark font-semibold" : "text-ink"
                    }`}
                  >
                    ⏱ Task Time Report
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {reportType === "monthly" && (
        <>
        <div className="flex flex-wrap items-end gap-3 px-5 py-4 border-b-[1.5px] border-rule bg-chalk no-print">
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wide">From</label>
            <input
              type="date"
              value={reportRange.start}
              onChange={(e) => setReportRange({ ...reportRange, start: e.target.value })}
              className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="text-[11px] font-semibold uppercase tracking-wide">To</label>
            <input
              type="date"
              value={reportRange.end}
              onChange={(e) => setReportRange({ ...reportRange, end: e.target.value })}
              className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
            />
          </div>
          <button
            onClick={handleGenerateReport}
            disabled={generatingReport}
            className="px-4 py-2 bg-green-mid text-white text-sm font-semibold rounded-lg hover:bg-green-dark transition-colors disabled:opacity-50"
          >
            {generatingReport ? "Generating..." : "Generate Report"}
          </button>
        </div>

        {reportError && <div className="px-5 py-2 text-xs text-red bg-red/5 no-print">{reportError}</div>}

        {reports.length === 0 ? (
          <div className="p-10 text-center">
            <div className="text-4xl mb-3">📄</div>
            <div className="text-sm text-mist">No reports generated yet. Generate your first one above.</div>
          </div>
        ) : (
          <div>
            {reports.map((r) => {
              const expanded = expandedReportId === r.id;
              return (
                <div key={r.id} className="border-b border-rule last:border-0">
                  <button
                    onClick={() => setExpandedReportId(expanded ? null : r.id)}
                    className="w-full flex items-center justify-between px-5 py-3 text-left hover:bg-chalk no-print"
                  >
                    <span className="text-sm font-medium">
                      {r.period_start} to {r.period_end}
                    </span>
                    <span className="flex items-center gap-2">
                      <span
                        className={`text-[10px] font-mono uppercase tracking-wide px-1.5 py-0.5 rounded ${
                          r.generated_by === "auto" ? "bg-blue/10 text-blue" : "bg-green-pale text-green-mid"
                        }`}
                      >
                        {r.generated_by}
                      </span>
                      <span className="text-xs text-mist">{expanded ? "Hide ↑" : "View →"}</span>
                    </span>
                  </button>

                  {expanded && (
                    <div className="px-5 pb-5">
                      <div className="flex items-center justify-between mb-3">
                        <div className="font-serif text-base text-green-dark">
                          Recap: {r.period_start} to {r.period_end}
                        </div>
                        <button
                          onClick={() => window.print()}
                          className="no-print px-3 py-1.5 border-[1.5px] border-rule rounded-lg text-xs font-semibold hover:border-green-mid transition-colors"
                        >
                          🖨 Print
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
                        <StatChip
                          label="Budget vs. Actual"
                          value={fmtMoney(r.data.expenses.totalSpent)}
                          sub={`Pro-rated budget: ${fmtMoney(r.data.expenses.totalBudgetProRated)}`}
                          valueColor={r.data.expenses.totalSpent > r.data.expenses.totalBudgetProRated ? "#dc2626" : "#2d6a4f"}
                        />
                        <StatChip
                          label="Dollar Spot"
                          value={r.data.disease.noHistoricalData ? "No data" : `${r.data.disease.daysAboveDollarSpotThreshold}d`}
                          sub={
                            r.data.disease.noHistoricalData
                              ? "Historical logging hadn't started yet for this period"
                              : `days above threshold of ${r.data.disease.daysLogged} logged`
                          }
                          tagColor={r.data.disease.daysAboveDollarSpotThreshold > 0 ? "warn" : "ok"}
                        />
                        <StatChip
                          label="Equipment"
                          value={String(r.data.equipment.completedMaintenance.length)}
                          sub={`services completed · ${r.data.equipment.currentIssues.length} currently need attention`}
                          tagColor={r.data.equipment.currentIssues.length > 0 ? "amber" : "ok"}
                        />
                      </div>

                      {r.ai_narrative && (
                        <div className="bg-chalk border-[1.5px] border-rule rounded-lg p-4 mb-4">
                          <div className="text-[10px] font-mono uppercase tracking-wider text-mist mb-2">
                            AI Agronomist Recap
                          </div>
                          <div className="text-sm text-ink leading-relaxed">{r.ai_narrative}</div>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-4 text-xs">
                        <div>
                          <div className="text-[10px] font-mono uppercase tracking-wider text-mist mb-1.5">
                            By Category
                          </div>
                          {r.data.expenses.byCategory.length === 0 ? (
                            <div className="text-mist">No categories set</div>
                          ) : (
                            r.data.expenses.byCategory.map((c) => (
                              <div key={c.name} className="flex justify-between py-1 border-b border-rule">
                                <span>{c.name}</span>
                                <span className="font-mono">
                                  {fmtMoney(c.spent)} / {fmtMoney(c.budgetProRated)}
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                        <div>
                          <div className="text-[10px] font-mono uppercase tracking-wider text-mist mb-1.5">
                            Applications Logged
                          </div>
                          {r.data.pestApplications.length === 0 && r.data.fertilizerApplications.length === 0 ? (
                            <div className="text-mist">None logged this period</div>
                          ) : (
                            <>
                              {r.data.pestApplications.map((a, i) => (
                                <div key={`p${i}`} className="py-1 border-b border-rule">
                                  {a.target} ({a.product}) — {new Date(a.applied_at).toLocaleDateString()}
                                </div>
                              ))}
                              {r.data.fertilizerApplications.map((a, i) => (
                                <div key={`f${i}`} className="py-1 border-b border-rule">
                                  {a.product} — {new Date(a.application_date).toLocaleDateString()}
                                </div>
                              ))}
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        </>
        )}

        {reportType === "labor" && (
          <>
            <div className="flex flex-wrap items-end gap-3 px-5 py-4 border-b-[1.5px] border-rule bg-chalk no-print">
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wide">From</label>
                <input
                  type="date"
                  value={laborRange.start}
                  onChange={(e) => setLaborRange({ ...laborRange, start: e.target.value })}
                  className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wide">To</label>
                <input
                  type="date"
                  value={laborRange.end}
                  onChange={(e) => setLaborRange({ ...laborRange, end: e.target.value })}
                  className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
                />
              </div>
              <button
                onClick={handleGenerateLaborReport}
                disabled={generatingLaborReport}
                className="px-4 py-2 bg-green-mid text-white text-sm font-semibold rounded-lg hover:bg-green-dark transition-colors disabled:opacity-50"
              >
                {generatingLaborReport ? "Generating..." : "Generate Report"}
              </button>
              {laborReport && (
                <a
                  href={`/api/reports/labor?start=${laborRange.start}&end=${laborRange.end}&format=csv`}
                  className="px-4 py-2 border-[1.5px] border-rule rounded-lg text-sm font-semibold hover:border-green-mid transition-colors no-print"
                >
                  ⬇ Download CSV
                </a>
              )}
            </div>

            {laborReportError && <div className="px-5 py-2 text-xs text-red bg-red/5 no-print">{laborReportError}</div>}

            {!laborReport ? (
              <div className="p-10 text-center">
                <div className="text-4xl mb-3">👷</div>
                <div className="text-sm text-mist">Pick a date range and generate a report above.</div>
              </div>
            ) : (
              <div className="p-5">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                  <StatChip label="Tasks" value={String(laborReport.totals.taskCount)} sub={`${laborReport.startDate} – ${laborReport.endDate}`} />
                  <StatChip label="Target" value={formatMinutes(laborReport.totals.targetMinutes)} sub="planned duration" />
                  <StatChip label="Actual" value={formatMinutes(laborReport.totals.actualMinutes)} sub="worked duration" />
                  <StatChip
                    label="Variance"
                    value={`${laborReport.totals.varianceMinutes >= 0 ? "+" : ""}${formatMinutes(laborReport.totals.varianceMinutes)}`}
                    sub={`labor cost: ${fmtMoney(laborReport.totals.cost)}`}
                    valueColor={laborReport.totals.varianceMinutes > 0 ? "#dc2626" : "#2d6a4f"}
                  />
                </div>

                {laborReport.rows.length === 0 ? (
                  <div className="text-sm text-mist text-center py-6">No completed tasks in this date range.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-[10px] font-mono uppercase tracking-wide text-mist border-b border-rule">
                          <th className="py-2 pr-3">Date</th>
                          <th className="py-2 pr-3">Employee</th>
                          <th className="py-2 pr-3">Task</th>
                          <th className="py-2 pr-3">Category</th>
                          <th className="py-2 pr-3 text-right">Target</th>
                          <th className="py-2 pr-3 text-right">Actual</th>
                          <th className="py-2 pr-3 text-right">Variance</th>
                          <th className="py-2 text-right">Cost</th>
                        </tr>
                      </thead>
                      <tbody>
                        {laborReport.rows.map((r) => (
                          <tr key={r.taskId} className="border-b border-rule last:border-0">
                            <td className="py-2 pr-3 whitespace-nowrap">{r.date}</td>
                            <td className="py-2 pr-3">{r.employeeName}</td>
                            <td className="py-2 pr-3">{r.taskName}</td>
                            <td className="py-2 pr-3 text-mist">{r.category ?? "—"}</td>
                            <td className="py-2 pr-3 text-right font-mono">
                              {r.targetMinutes != null ? formatMinutes(r.targetMinutes) : "—"}
                            </td>
                            <td className="py-2 pr-3 text-right font-mono">{formatMinutes(r.actualMinutes)}</td>
                            <td
                              className={`py-2 pr-3 text-right font-mono ${
                                r.varianceMinutes != null && r.varianceMinutes > 0 ? "text-red" : "text-green-mid"
                              }`}
                            >
                              {r.varianceMinutes != null
                                ? `${r.varianceMinutes >= 0 ? "+" : ""}${formatMinutes(r.varianceMinutes)}${
                                    r.variancePct != null ? ` (${r.variancePct >= 0 ? "+" : ""}${Math.round(r.variancePct)}%)` : ""
                                  }`
                                : "—"}
                            </td>
                            <td className="py-2 text-right font-mono">{r.cost != null ? fmtMoney(r.cost) : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="mt-5">
                  <div className="text-[10px] font-mono uppercase tracking-wider text-mist mb-1.5">
                    Non-Billable Labor this period
                  </div>
                  {laborReport.nonBillable.length === 0 ? (
                    <div className="text-xs text-mist">None recorded.</div>
                  ) : (
                    <div className="text-xs">
                      {laborReport.nonBillable.map((nb) => (
                        <div key={nb.employeeName} className="flex justify-between py-1 border-b border-rule">
                          <span>{nb.employeeName}</span>
                          <span className="font-mono">
                            {formatMinutes(nb.minutes)} · {fmtMoney(nb.cost)}
                          </span>
                        </div>
                      ))}
                      <div className="flex justify-between py-1.5 font-semibold">
                        <span>Total</span>
                        <span className="font-mono">{fmtMoney(laborReport.nonBillableTotalCost)}</span>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {reportType === "taskTime" && (
          <>
            <div className="flex flex-wrap items-end gap-3 px-5 py-4 border-b-[1.5px] border-rule bg-chalk no-print">
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wide">From</label>
                <input
                  type="date"
                  value={taskTimeRange.start}
                  onChange={(e) => setTaskTimeRange({ ...taskTimeRange, start: e.target.value })}
                  className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wide">To</label>
                <input
                  type="date"
                  value={taskTimeRange.end}
                  onChange={(e) => setTaskTimeRange({ ...taskTimeRange, end: e.target.value })}
                  className="px-3 py-2 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
                />
              </div>
              <button
                onClick={handleGenerateTaskTimeReport}
                disabled={generatingTaskTimeReport}
                className="px-4 py-2 bg-green-mid text-white text-sm font-semibold rounded-lg hover:bg-green-dark transition-colors disabled:opacity-50"
              >
                {generatingTaskTimeReport ? "Generating..." : "Generate Report"}
              </button>
              {taskTimeReport && (
                <a
                  href={`/api/reports/task-time?start=${taskTimeRange.start}&end=${taskTimeRange.end}&format=csv`}
                  className="px-4 py-2 border-[1.5px] border-rule rounded-lg text-sm font-semibold hover:border-green-mid transition-colors no-print"
                >
                  ⬇ Download CSV
                </a>
              )}
            </div>

            {taskTimeReportError && <div className="px-5 py-2 text-xs text-red bg-red/5 no-print">{taskTimeReportError}</div>}

            {!taskTimeReport ? (
              <div className="p-10 text-center">
                <div className="text-4xl mb-3">⏱</div>
                <div className="text-sm text-mist">Pick a date range and generate a report above.</div>
              </div>
            ) : (
              <div className="p-5">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
                  <StatChip
                    label="Distinct Tasks"
                    value={String(taskTimeReport.rows.length)}
                    sub={`${taskTimeReport.startDate} – ${taskTimeReport.endDate}`}
                  />
                  <StatChip label="Completions" value={String(taskTimeReport.totals.taskCount)} sub="total, all tasks" />
                  <StatChip
                    label="Total Time"
                    value={formatMinutes(taskTimeReport.totals.totalActualMinutes)}
                    sub="worked duration"
                  />
                </div>

                {taskTimeReport.rows.length === 0 ? (
                  <div className="text-sm text-mist text-center py-6">No completed tasks in this date range.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-[10px] font-mono uppercase tracking-wide text-mist border-b border-rule">
                          <th className="py-2 pr-3">Task</th>
                          <th className="py-2 pr-3 text-right">Completions</th>
                          <th className="py-2 pr-3 text-right">Avg Actual</th>
                          <th className="py-2 pr-3 text-right">Total Actual</th>
                          <th className="py-2 text-right">Avg Target</th>
                        </tr>
                      </thead>
                      <tbody>
                        {taskTimeReport.rows.map((r) => (
                          <tr key={r.taskName} className="border-b border-rule last:border-0">
                            <td className="py-2 pr-3">{r.taskName}</td>
                            <td className="py-2 pr-3 text-right font-mono">{r.count}</td>
                            <td className="py-2 pr-3 text-right font-mono">{formatMinutes(r.avgActualMinutes)}</td>
                            <td className="py-2 pr-3 text-right font-mono font-semibold">{formatMinutes(r.totalActualMinutes)}</td>
                            <td className="py-2 text-right font-mono text-mist">
                              {r.avgTargetMinutes != null ? formatMinutes(r.avgTargetMinutes) : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
