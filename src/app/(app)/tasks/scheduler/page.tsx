"use client";

import { localDateStr } from "@/lib/localDate";
import { useState, useEffect, useMemo } from "react";
import { createClient } from "@/lib/supabase/client";
import { resolveCourseIdClient } from "@/lib/supabase/course-context";
import { MOW_DIRECTIONS, type MowDirection } from "@/lib/mowDirections";
import MowDirectionIcon from "@/components/tasks/MowDirectionIcon";
import { CLEANUP_LAP_DIRECTIONS, type CleanupLapDirection } from "@/lib/cleanupLapDirections";
import CleanupLapDirectionIcon from "@/components/tasks/CleanupLapDirectionIcon";
import { parseEstimatedMinutes } from "@/lib/taskDuration";
import { datesInRange, shortDay, MAX_SERIES_DAYS } from "@/lib/multiDay";

interface TaskTemplate {
  id: string;
  name: string;
  category: string;
  estimated_duration: string | null;
  target_minutes: number | null;
  icon: string | null;
}

interface Employee {
  id: string;
  name: string;
  is_active: boolean;
  one_task_at_a_time: boolean;
}

interface TimeOffEvent {
  employee_id: string;
  start_date: string;
  end_date: string;
}

interface TaskAssignment {
  id: string;
  course_id: string;
  template_id: string | null;
  name: string;
  assigned_to: string | null;
  scheduled_date: string;
  priority: number;
  mow_direction: MowDirection | null;
  cleanup_lap_direction: CleanupLapDirection | null;
  icon: string | null;
  status: "not_started" | "in_progress" | "paused" | "complete";
  estimated_minutes: number | null;
  started_at: string | null;
  completed_at: string | null;
  paused_minutes: number | null;
  quality_rating: number | null;
  notes: string | null;
  series_id?: string | null;
}

interface EmployeeStat {
  employeeId: string;
  name: string;
  avgMinutes: number | null;
  completions: number;
  avgQuality: number | null;
  qualityCount: number;
}

const todayStr = () => localDateStr();
const emptyForm = {
  template_id: "",
  name: "",
  assigned_to: "",
  scheduled_date: todayStr(),
  end_date: "",
  include_saturdays: false,
  include_sundays: false,
  priority: "1",
  mow_direction: "" as MowDirection | "",
  cleanup_lap_direction: "" as CleanupLapDirection | "",
  notes: "",
};

export default function TaskSchedulerPage() {
  const [courseId, setCourseId] = useState<string | null>(null);
  const [templates, setTemplates] = useState<TaskTemplate[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [timeOff, setTimeOff] = useState<TimeOffEvent[]>([]);
  const [assignments, setAssignments] = useState<TaskAssignment[]>([]);
  const [dateFilter, setDateFilter] = useState(todayStr());
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [addForm, setAddForm] = useState(emptyForm);
  const [suggestMetric, setSuggestMetric] = useState<"speed" | "quality">("speed");
  const [notice, setNotice] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      const supabase = createClient();
      const context = await resolveCourseIdClient(supabase);

      if (!context) {
        setChecking(false);
        return;
      }
      setCourseId(context.courseId);

      const loadAssignments = async () => {
        const all: TaskAssignment[] = [];
        for (let from = 0; ; from += 1000) {
          const { data } = await supabase
            .from("task_assignments")
            .select("*")
            .eq("course_id", context.courseId)
            .order("scheduled_date", { ascending: false })
            .order("id")
            .range(from, from + 999);
          all.push(...((data ?? []) as TaskAssignment[]));
          if (!data || data.length < 1000) return all;
        }
      };

      const [{ data: tpl }, { data: emp }, assign, { data: off }] = await Promise.all([
        supabase.from("task_templates").select("id, name, category, estimated_duration, target_minutes, icon").eq("course_id", context.courseId).order("name"),
        supabase.from("employees").select("id, name, is_active, one_task_at_a_time").eq("course_id", context.courseId).eq("is_active", true).order("name"),
        loadAssignments(),
        supabase
          .from("calendar_events")
          .select("employee_id, start_date, end_date")
          .eq("course_id", context.courseId)
          .eq("event_type", "time_off"),
      ]);
      setTemplates(tpl ?? []);
      setEmployees(emp ?? []);
      setAssignments(assign);
      setTimeOff((off ?? []) as TimeOffEvent[]);
      setChecking(false);
    }
    load();
  }, []);

  const filtered = assignments.filter((a) => a.scheduled_date === dateFilter);

  const isMultiDay = !editingId && addForm.end_date > addForm.scheduled_date;
  const rangeDates = isMultiDay
    ? datesInRange(addForm.scheduled_date, addForm.end_date, {
        saturdays: addForm.include_saturdays,
        sundays: addForm.include_sundays,
      })
    : [];

  // Days of this multi-day task that haven't been started, after the given one.
  function laterDays(a: TaskAssignment) {
    if (!a.series_id) return [];
    return assignments.filter(
      (x) => x.series_id === a.series_id && x.scheduled_date > a.scheduled_date && x.status === "not_started"
    );
  }

  function lastDay(seriesId: string) {
    return assignments.reduce((last, x) => (x.series_id === seriesId && x.scheduled_date > last ? x.scheduled_date : last), "");
  }

  function isEmployeeOff(employeeId: string, date: string) {
    return timeOff.some((t) => t.employee_id === employeeId && t.start_date <= date && date <= t.end_date);
  }

  // Real history for this specific recurring task, per employee — the raw
  // averages are shown alongside their sample size deliberately (rather than
  // picking a single "best" employee) so a superintendent can judge whether
  // one completion at 5 stars is actually more trustworthy than eight
  // completions averaging 4.6. We don't try to adjust for that ourselves.
  const employeeStats: EmployeeStat[] = useMemo(() => {
    if (!addForm.template_id) return [];
    const byEmployee = new Map<string, { durations: number[]; qualities: number[] }>();
    for (const a of assignments) {
      if (a.template_id !== addForm.template_id || a.status !== "complete" || !a.assigned_to) continue;
      if (!byEmployee.has(a.assigned_to)) byEmployee.set(a.assigned_to, { durations: [], qualities: [] });
      const entry = byEmployee.get(a.assigned_to)!;
      if (a.started_at && a.completed_at) {
        const rawMinutes = (new Date(a.completed_at).getTime() - new Date(a.started_at).getTime()) / 60000;
        entry.durations.push(Math.max(0, rawMinutes - Number(a.paused_minutes ?? 0)));
      }
      if (a.quality_rating != null) entry.qualities.push(a.quality_rating);
    }
    const stats: EmployeeStat[] = [];
    for (const [employeeId, { durations, qualities }] of byEmployee) {
      const employee = employees.find((e) => e.id === employeeId);
      if (!employee) continue; // inactive/deleted since — not assignable anyway
      stats.push({
        employeeId,
        name: employee.name,
        avgMinutes: durations.length ? durations.reduce((s, d) => s + d, 0) / durations.length : null,
        completions: durations.length,
        avgQuality: qualities.length ? qualities.reduce((s, q) => s + q, 0) / qualities.length : null,
        qualityCount: qualities.length,
      });
    }
    return stats.sort((a, b) => {
      if (suggestMetric === "speed") {
        if (a.avgMinutes == null) return 1;
        if (b.avgMinutes == null) return -1;
        return a.avgMinutes - b.avgMinutes;
      }
      if (a.avgQuality == null) return 1;
      if (b.avgQuality == null) return -1;
      return b.avgQuality - a.avgQuality;
    });
  }, [addForm.template_id, assignments, employees, suggestMetric]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!courseId) return;
    const template = templates.find((t) => t.id === addForm.template_id);
    const name = template ? template.name : addForm.name;
    if (!name) {
      setError("Pick a template or enter a task name.");
      return;
    }
    if (!editingId && addForm.end_date && addForm.end_date < addForm.scheduled_date) {
      setError("The end date is before the start date.");
      return;
    }
    if (!isMultiDay && addForm.assigned_to && isEmployeeOff(addForm.assigned_to, addForm.scheduled_date)) {
      setError(
        `${employees.find((e) => e.id === addForm.assigned_to)?.name ?? "This employee"} is scheduled off on ${addForm.scheduled_date} — pick another date or employee, or remove the time off first.`
      );
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    const supabase = createClient();

    if (editingId) {
      const existing = assignments.find((a) => a.id === editingId);
      const templateChanged = (addForm.template_id || null) !== (existing?.template_id ?? null);
      const { data: updated, error: updateError } = await supabase
        .from("task_assignments")
        .update({
          template_id: addForm.template_id || null,
          name,
          assigned_to: addForm.assigned_to || null,
          scheduled_date: addForm.scheduled_date,
          priority: Number(addForm.priority) || 1,
          mow_direction: addForm.mow_direction || null,
          cleanup_lap_direction: addForm.cleanup_lap_direction || null,
          notes: addForm.notes || null,
          ...(templateChanged
            ? {
                icon: template?.icon ?? null,
                estimated_minutes: template?.target_minutes ?? parseEstimatedMinutes(template?.estimated_duration),
              }
            : {}),
        })
        .eq("id", editingId)
        .select()
        .single();
      if (updateError) {
        setError(
          updateError.message.includes("row-level security policy")
            ? "You don't have permission to edit tasks. Ask an owner, superintendent, or assistant for access."
            : updateError.message
        );
      } else if (updated) {
        setAssignments((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
        notifyAssignee(updated.id, "updated");
        closeForm();
      }
      setSaving(false);
      return;
    }

    // A multi-day task is one ordinary task per day, tied together by series_id.
    const assignee = addForm.assigned_to;
    const wanted = isMultiDay ? rangeDates : [addForm.scheduled_date];
    const daysOff = assignee ? wanted.filter((d) => isEmployeeOff(assignee, d)) : [];
    const dates = wanted.filter((d) => !daysOff.includes(d));
    const problem =
      wanted.length > MAX_SERIES_DAYS
        ? `That's more than ${MAX_SERIES_DAYS} days. Pick an earlier end date.`
        : dates.length === 0
          ? "No working days in that range. Check the weekend boxes or the employee's time off."
          : null;
    if (problem) {
      setError(problem);
      setSaving(false);
      return;
    }

    const row = {
      course_id: courseId,
      template_id: addForm.template_id || null,
      name,
      assigned_to: assignee || null,
      priority: Number(addForm.priority) || 1,
      mow_direction: addForm.mow_direction || null,
      cleanup_lap_direction: addForm.cleanup_lap_direction || null,
      icon: template?.icon ?? null,
      estimated_minutes: template?.target_minutes ?? parseEstimatedMinutes(template?.estimated_duration),
      notes: addForm.notes || null,
      ...(dates.length > 1 ? { series_id: crypto.randomUUID() } : {}),
    };
    const { data, error: insertError } = await supabase
      .from("task_assignments")
      .insert(dates.map((scheduled_date) => ({ ...row, scheduled_date })))
      .select();

    if (insertError) {
      setError(
        insertError.message.includes("row-level security policy")
          ? "You don't have permission to schedule tasks. Ask an owner, superintendent, or assistant for access."
          : insertError.message
      );
    } else if (data) {
      setAssignments((prev) => [...data, ...prev]);
      // Later days are announced each morning, so only one push goes out now.
      const toAnnounce = data.length === 1 ? data[0] : data.find((a) => a.scheduled_date === todayStr());
      if (toAnnounce) notifyAssignee(toAnnounce.id, "assigned");
      if (isMultiDay) {
        setNotice(
          `Scheduled "${name}" for ${dates.length} day${dates.length === 1 ? "" : "s"}, ${shortDay(dates[0])} to ${shortDay(dates[dates.length - 1])}.` +
            (daysOff.length ? ` Skipped days off: ${daysOff.map(shortDay).join(", ")}.` : "")
        );
        setDateFilter(dates[0]);
      }
      setAddForm({ ...emptyForm, scheduled_date: addForm.scheduled_date });
      setShowAdd(false);
    }
    setSaving(false);
  }

  // Fire-and-forget: the push is a courtesy, the save already succeeded.
  function notifyAssignee(id: string, kind: "assigned" | "updated") {
    fetch("/api/tasks/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assignment_id: id, kind }),
    }).catch(() => {});
  }

  function closeForm() {
    setShowAdd(false);
    setEditingId(null);
    setAddForm(emptyForm);
  }

  function startEdit(a: TaskAssignment) {
    setEditingId(a.id);
    setNotice(null);
    setAddForm({
      ...emptyForm,
      template_id: a.template_id ?? "",
      name: a.template_id ? "" : a.name,
      assigned_to: a.assigned_to ?? "",
      scheduled_date: a.scheduled_date,
      priority: String(a.priority),
      mow_direction: a.mow_direction ?? "",
      cleanup_lap_direction: a.cleanup_lap_direction ?? "",
      notes: a.notes ?? "",
    });
    setShowAdd(true);
    setError(null);
  }

  // employeeId null = everyone.
  async function setOneAtATime(employeeId: string | null, value: boolean) {
    setError(null);
    const res = await fetch("/api/tasks/queue-mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ employee_id: employeeId ?? undefined, one_at_a_time: value }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Couldn't save that setting.");
      return;
    }
    setEmployees((prev) => prev.map((e) => (!employeeId || e.id === employeeId ? { ...e, one_task_at_a_time: value } : e)));
  }

  async function handleDeleteRest(from: TaskAssignment) {
    if (!from.series_id) return;
    const supabase = createClient();
    const { data, error: deleteError } = await supabase
      .from("task_assignments")
      .delete()
      .eq("series_id", from.series_id)
      .gte("scheduled_date", from.scheduled_date)
      .eq("status", "not_started")
      .select("id");
    if (deleteError || !data?.length) {
      setError("You don't have permission to delete tasks. Ask an owner, superintendent, or assistant for access.");
    } else {
      const gone = new Set(data.map((d) => d.id));
      setAssignments((prev) => prev.filter((a) => !gone.has(a.id)));
    }
    setDeletingId(null);
  }

  async function handleDelete(id: string) {
    setDeletingId(null);
    const supabase = createClient();
    const { error: deleteError } = await supabase.from("task_assignments").delete().eq("id", id);
    if (deleteError) {
      setError(
        deleteError.message.includes("row-level security policy")
          ? "You don't have permission to delete tasks. Ask an owner, superintendent, or assistant for access."
          : deleteError.message
      );
    } else {
      setAssignments((prev) => prev.filter((a) => a.id !== id));
    }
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
        <div className="text-sm text-mist">Set up your course profile before scheduling tasks.</div>
      </div>
    );
  }

  return (
    <>
      <div>
        <div className="font-mono text-[10px] uppercase tracking-widest text-green-forest mb-1">Task Scheduler</div>
        <div className="font-serif text-2xl text-green-dark">Assign &amp; Schedule Tasks</div>
      </div>

      {error && (
        <div className="bg-red/5 border-[1.5px] border-red/40 rounded-lg px-4 py-2 text-xs text-red">{error}</div>
      )}
      {notice && (
        <div className="bg-green-pale border-[1.5px] border-green-bright rounded-lg px-4 py-2 text-xs text-green-dark">{notice}</div>
      )}

      <div className="bg-white border-[1.5px] border-rule rounded-[10px] overflow-hidden shrink-0">
        <div className="flex items-center justify-between px-5 py-4 border-b-[1.5px] border-rule flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <div className="font-serif text-lg text-green-dark">Assignments</div>
            <input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="px-2 py-1.5 border-[1.5px] border-rule rounded-lg text-sm"
            />
          </div>
          <button
            onClick={() => (showAdd ? closeForm() : setShowAdd(true))}
            className="px-3.5 py-1.5 bg-green-mid text-white text-xs font-semibold rounded-lg hover:bg-green-dark transition-colors"
          >
            {showAdd ? "Cancel" : "+ Schedule Task"}
          </button>
        </div>

        {showAdd && (
          <form onSubmit={handleAdd} className="flex flex-wrap items-end gap-2 px-5 py-4 border-b-[1.5px] border-rule bg-chalk">
            {editingId && (
              <div className="w-full text-xs text-mist">
                Editing a task — the assigned employee gets a new notification when you save.
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Template</label>
              <select
                value={addForm.template_id}
                onChange={(e) => setAddForm({ ...addForm, template_id: e.target.value, name: "" })}
                className="w-40 px-2 py-2 border-[1.5px] border-rule rounded-lg text-sm"
              >
                <option value="">Ad-hoc (type below)</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.category} — {t.name}
                  </option>
                ))}
              </select>
            </div>
            {!addForm.template_id && (
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wide">Task Name</label>
                <input
                  value={addForm.name}
                  onChange={(e) => setAddForm({ ...addForm, name: e.target.value })}
                  placeholder="Ad-hoc task"
                  className="w-36 px-2 py-2 border-[1.5px] border-rule rounded-lg text-sm"
                />
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Assign To</label>
              <select
                value={addForm.assigned_to}
                onChange={(e) => setAddForm({ ...addForm, assigned_to: e.target.value })}
                className="w-36 px-2 py-2 border-[1.5px] border-rule rounded-lg text-sm"
              >
                <option value="">Unassigned</option>
                {employees.map((e) => {
                  // Over several days, days off are skipped rather than blocking the pick.
                  const off = !isMultiDay && isEmployeeOff(e.id, addForm.scheduled_date);
                  return (
                    <option key={e.id} value={e.id} disabled={off}>
                      {e.name}
                      {off ? " (Off)" : ""}
                    </option>
                  );
                })}
              </select>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">{editingId ? "Date" : "Start date"}</label>
              <input
                type="date"
                value={addForm.scheduled_date}
                onChange={(e) => setAddForm({ ...addForm, scheduled_date: e.target.value })}
                className="px-2 py-2 border-[1.5px] border-rule rounded-lg text-sm"
              />
            </div>
            {!editingId && (
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] font-semibold uppercase tracking-wide">End date (optional)</label>
                <input
                  type="date"
                  value={addForm.end_date}
                  min={addForm.scheduled_date}
                  onChange={(e) => setAddForm({ ...addForm, end_date: e.target.value })}
                  className="px-2 py-2 border-[1.5px] border-rule rounded-lg text-sm"
                />
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Task #</label>
              <input
                type="number"
                min="1"
                value={addForm.priority}
                onChange={(e) => setAddForm({ ...addForm, priority: e.target.value })}
                className="w-16 px-2 py-2 border-[1.5px] border-rule rounded-lg text-sm"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Mow Direction</label>
              <div className="flex gap-1 bg-white border-[1.5px] border-rule rounded-lg p-1">
                {MOW_DIRECTIONS.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    title={d.label}
                    onClick={() => setAddForm({ ...addForm, mow_direction: addForm.mow_direction === d.value ? "" : d.value })}
                    className={`p-1 rounded transition-colors ${
                      addForm.mow_direction === d.value ? "bg-green-pale text-green-mid" : "text-mist hover:text-ink"
                    }`}
                  >
                    <MowDirectionIcon direction={d.value} />
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Cleanup Lap</label>
              <div className="flex gap-1 bg-white border-[1.5px] border-rule rounded-lg p-1">
                {CLEANUP_LAP_DIRECTIONS.map((d) => (
                  <button
                    key={d.value}
                    type="button"
                    title={d.label}
                    onClick={() =>
                      setAddForm({
                        ...addForm,
                        cleanup_lap_direction: addForm.cleanup_lap_direction === d.value ? "" : d.value,
                      })
                    }
                    className={`p-1 rounded transition-colors ${
                      addForm.cleanup_lap_direction === d.value ? "bg-green-pale text-green-mid" : "text-mist hover:text-ink"
                    }`}
                  >
                    <CleanupLapDirectionIcon direction={d.value} />
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-col gap-1.5 flex-1 min-w-[120px]">
              <label className="text-[11px] font-semibold uppercase tracking-wide">Notes</label>
              <input
                value={addForm.notes}
                onChange={(e) => setAddForm({ ...addForm, notes: e.target.value })}
                placeholder="Notes"
                className="px-2 py-2 border-[1.5px] border-rule rounded-lg text-sm w-full"
              />
            </div>
            {isMultiDay && (
              <div className="w-full flex flex-wrap items-center gap-4 text-xs text-ink">
                {(
                  [
                    ["include_saturdays", "Include Saturdays"],
                    ["include_sundays", "Include Sundays"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="flex items-center gap-1.5">
                    <input type="checkbox" checked={addForm[key]} onChange={(e) => setAddForm({ ...addForm, [key]: e.target.checked })} />
                    {label}
                  </label>
                ))}
                <span className="text-mist">
                  {rangeDates.length > MAX_SERIES_DAYS
                    ? `More than ${MAX_SERIES_DAYS} days — pick an earlier end date.`
                    : `${rangeDates.length} day${rangeDates.length === 1 ? "" : "s"}, one task each day.`}
                </span>
              </div>
            )}
            <button type="submit" disabled={saving} className="px-4 py-2 bg-green-mid text-white text-sm font-semibold rounded-lg hover:bg-green-dark transition-colors disabled:opacity-50">
              {saving ? "Saving..." : editingId ? "Save changes" : "Save"}
            </button>

            {addForm.template_id && (
              <div className="w-full flex flex-col gap-2 pt-3 mt-1 border-t border-rule">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-semibold uppercase tracking-wide">Suggest an employee</label>
                  <div className="flex gap-1 bg-white border-[1.5px] border-rule rounded-lg p-0.5">
                    {(["speed", "quality"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setSuggestMetric(m)}
                        className={`px-2.5 py-1 rounded text-[11px] font-semibold capitalize transition-colors ${
                          suggestMetric === m ? "bg-green-mid text-white" : "text-mist hover:text-ink"
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>
                {employeeStats.length === 0 ? (
                  <div className="text-xs text-mist">
                    No completed history yet for this task — suggestions will appear once a few are done.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {employeeStats.map((s, i) => (
                      <button
                        key={s.employeeId}
                        type="button"
                        onClick={() => setAddForm({ ...addForm, assigned_to: s.employeeId })}
                        className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs border-[1.5px] transition-colors ${
                          addForm.assigned_to === s.employeeId
                            ? "bg-green-pale border-green-mid text-green-dark"
                            : "border-rule hover:border-green-mid"
                        }`}
                      >
                        {i === 0 && <span title={suggestMetric === "speed" ? "Fastest on record" : "Best quality on record"}>⭐</span>}
                        <span className="font-semibold">{s.name}</span>
                        <span className="text-mist font-mono">
                          {suggestMetric === "speed"
                            ? s.avgMinutes != null
                              ? `${Math.round(s.avgMinutes)} min avg`
                              : "no timed runs"
                            : s.avgQuality != null
                            ? `${s.avgQuality.toFixed(1)}★ avg`
                            : "no ratings"}
                        </span>
                        <span className="text-mist">
                          ({suggestMetric === "speed" ? s.completions : s.qualityCount}x)
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </form>
        )}

        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <div className="text-4xl mb-3">🗓️</div>
            <div className="text-sm text-mist">No tasks scheduled for {dateFilter}.</div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
            <thead>
              <tr className="text-[10px] font-mono uppercase tracking-wider text-mist border-b border-rule">
                <th className="text-left px-5 py-2.5 font-medium">Task</th>
                <th className="text-left px-3 py-2.5 font-medium">Assigned To</th>
                <th className="text-left px-3 py-2.5 font-medium">Task #</th>
                <th className="text-left px-3 py-2.5 font-medium">Status</th>
                <th className="text-right px-5 py-2.5 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((a) => (
                <tr key={a.id} className="border-b border-rule last:border-0">
                  <td className="px-5 py-2.5 font-medium">
                    <span className="inline-flex items-center gap-1.5">
                      {a.icon && <span>{a.icon}</span>}
                      {a.name}
                      <MowDirectionIcon direction={a.mow_direction} />
                      <CleanupLapDirectionIcon direction={a.cleanup_lap_direction} />
                      {a.series_id && (
                        <span className="text-[10px] font-mono font-normal text-mist">
                          multi-day · through {shortDay(lastDay(a.series_id))}
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-mist">{employees.find((e) => e.id === a.assigned_to)?.name ?? "Unassigned"}</td>
                  <td className="px-3 py-2.5">
                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded font-mono bg-green-pale text-green-mid">
                      TASK {a.priority}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-mist">{a.status.replace("_", " ")}</td>
                  <td className="px-5 py-2.5 text-right">
                    {a.status !== "complete" && (
                      <button onClick={() => startEdit(a)} className="text-mist text-xs font-semibold hover:text-green-mid mr-3">
                        Edit
                      </button>
                    )}
                    {deletingId === a.id ? (
                      <span className="inline-flex items-center gap-2 text-xs font-semibold">
                        <span className="text-mist font-normal">Delete:</span>
                        <button onClick={() => handleDelete(a.id)} className="text-red">
                          This day
                        </button>
                        <button onClick={() => handleDeleteRest(a)} className="text-red">
                          This + {laterDays(a).length} later
                        </button>
                        <button onClick={() => setDeletingId(null)} className="text-mist">
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        onClick={() => (laterDays(a).length ? setDeletingId(a.id) : handleDelete(a.id))}
                        className="text-mist text-xs font-semibold hover:text-red"
                      >
                        Delete
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {employees.length > 0 && (
        <div className="bg-white border-[1.5px] border-rule rounded-[10px] overflow-hidden shrink-0">
          <div className="flex items-center justify-between px-5 py-4 border-b-[1.5px] border-rule flex-wrap gap-3">
            <div>
              <div className="font-serif text-lg text-green-dark">What employees see</div>
              <div className="text-xs text-mist">All their tasks, or only the current one until it&apos;s finished.</div>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-mist">Everyone:</span>
              <button onClick={() => setOneAtATime(null, false)} className="px-2.5 py-1 border-[1.5px] border-rule rounded-lg font-semibold hover:border-green-mid">
                All tasks
              </button>
              <button onClick={() => setOneAtATime(null, true)} className="px-2.5 py-1 border-[1.5px] border-rule rounded-lg font-semibold hover:border-green-mid">
                One at a time
              </button>
            </div>
          </div>
          <div className="divide-y divide-rule">
            {employees.map((e) => (
              <div key={e.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                <span className="text-ink">{e.name}</span>
                <div className="flex gap-1 bg-chalk border-[1.5px] border-rule rounded-lg p-0.5">
                  {[false, true].map((value) => (
                    <button
                      key={String(value)}
                      onClick={() => setOneAtATime(e.id, value)}
                      aria-pressed={!!e.one_task_at_a_time === value}
                      className={`px-2.5 py-1 rounded text-[11px] font-semibold transition-colors ${
                        !!e.one_task_at_a_time === value ? "bg-green-mid text-white" : "text-mist hover:text-ink"
                      }`}
                    >
                      {value ? "One at a time" : "All tasks"}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
