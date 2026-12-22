"use client";

import { useState, useEffect, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { resolveCourseIdClient } from "@/lib/supabase/course-context";
import { computeWeeklyPayroll, getWeekStart } from "@/lib/payroll";
import PinGate from "@/components/PinGate";

interface Employee {
  id: string;
  name: string;
  hourly_rate: number;
  is_active: boolean;
}

interface TimeEntry {
  employee_id: string;
  clock_in: string;
  clock_out: string | null;
}

export default function PayrollPage() {
  return (
    <PinGate>
      <PayrollPageInner />
    </PinGate>
  );
}

function PayrollPageInner() {
  const [courseId, setCourseId] = useState<string | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [entries, setEntries] = useState<TimeEntry[]>([]);
  const [checking, setChecking] = useState(true);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(interval);
  }, []);

  const weekStart = useMemo(() => getWeekStart(new Date()), []);

  useEffect(() => {
    async function load() {
      const supabase = createClient();
      const context = await resolveCourseIdClient(supabase);

      if (!context) {
        setChecking(false);
        return;
      }
      setCourseId(context.courseId);

      const [{ data: emp }, { data: timeRows }] = await Promise.all([
        supabase.from("employees").select("id, name, is_active").eq("course_id", context.courseId),
        supabase
          .from("time_entries")
          .select("employee_id, clock_in, clock_out")
          .eq("course_id", context.courseId)
          .gte("clock_in", weekStart.toISOString()),
      ]);

      const ids = (emp ?? []).map((e) => e.id);
      const { data: rates } = ids.length
        ? await supabase.from("employee_pay_rates").select("employee_id, hourly_rate").in("employee_id", ids)
        : { data: [] as { employee_id: string; hourly_rate: number }[] };
      const rateMap = new Map((rates ?? []).map((r) => [r.employee_id, Number(r.hourly_rate)]));

      setEmployees((emp ?? []).map((e) => ({ ...e, hourly_rate: rateMap.get(e.id) ?? 0 })));
      setEntries(timeRows ?? []);
      setChecking(false);
    }
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const payroll = useMemo(() => computeWeeklyPayroll(employees, entries, weekStart, now), [employees, entries, weekStart, now]);
  const weekTotal = payroll.reduce((sum, p) => sum + p.totalPay, 0);
  const weekHours = payroll.reduce((sum, p) => sum + p.regularHours + p.otHours, 0);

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
        <div className="text-sm text-mist">Set up your course profile first.</div>
      </div>
    );
  }

  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);

  return (
    <>
      <div>
        <div className="font-mono text-[10px] uppercase tracking-widest text-green-forest mb-1">Estimated Hours</div>
        <div className="font-serif text-2xl text-green-dark">Estimated Time Worked — This Week</div>
        <div className="text-[13px] text-mist mt-1">
          {weekStart.toLocaleDateString("en-US", { month: "short", day: "numeric" })} –{" "}
          {weekEnd.toLocaleDateString("en-US", { month: "short", day: "numeric" })} · {weekHours.toFixed(1)} hrs ·{" "}
          <span className="font-semibold text-green-dark">${weekTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span> estimated
        </div>
        <div className="mt-2 text-[12px] text-ink bg-amber/10 border border-amber/30 rounded-lg px-3 py-2 max-w-[640px]">
          Guideline only — not payroll. Hours come from crew Start Day / End Day and must be confirmed by the superintendent before they are used for pay.
        </div>
      </div>

      <div className="bg-white border-[1.5px] border-rule rounded-[10px] overflow-hidden shrink-0">
        <div className="px-5 py-4 border-b-[1.5px] border-rule font-serif text-lg text-green-dark">This Week, By Employee</div>
        {payroll.length === 0 ? (
          <div className="p-10 text-center">
            <div className="text-4xl mb-3">💵</div>
            <div className="text-sm text-mist">No active employees or time logged yet this week.</div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
            <thead>
              <tr className="text-[10px] font-mono uppercase tracking-wider text-mist border-b border-rule">
                <th className="text-left px-5 py-2.5 font-medium">Employee</th>
                <th className="text-left px-3 py-2.5 font-medium">Regular Hrs</th>
                <th className="text-left px-3 py-2.5 font-medium">Over-40 Hrs</th>
                <th className="text-left px-3 py-2.5 font-medium">Est. Regular Cost</th>
                <th className="text-left px-3 py-2.5 font-medium">Est. Over-40 Cost</th>
                <th className="text-left px-3 py-2.5 font-medium">Est. Total</th>
              </tr>
            </thead>
            <tbody>
              {payroll.map((p) => (
                <tr key={p.employeeId} className="border-b border-rule last:border-0">
                  <td className="px-5 py-2.5 font-medium">{p.name}</td>
                  <td className="px-3 py-2.5 font-mono">{p.regularHours.toFixed(2)}</td>
                  <td className="px-3 py-2.5 font-mono">
                    {p.otHours > 0 ? (
                      <span className="text-amber font-semibold">{p.otHours.toFixed(2)}</span>
                    ) : (
                      "0.00"
                    )}
                  </td>
                  <td className="px-3 py-2.5 font-mono">${p.regularPay.toFixed(2)}</td>
                  <td className="px-3 py-2.5 font-mono">{p.otPay > 0 ? `$${p.otPay.toFixed(2)}` : "—"}</td>
                  <td className="px-3 py-2.5 font-mono font-semibold text-green-dark">${p.totalPay.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </>
  );
}
