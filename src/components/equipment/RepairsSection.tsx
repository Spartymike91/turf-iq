"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { localDateStr } from "@/lib/localDate";
import SectionToggle from "@/components/ui/SectionToggle";

interface Repair {
  id: string;
  description: string;
  work_done: string | null;
  minutes_spent: number | null;
  cost: number | null;
  status: "open" | "done";
  completed_on: string | null;
  created_at: string;
}

interface RepairTask {
  id: string;
  repair_id: string;
  scheduled_date: string;
  assigned_to: string | null;
}

interface Props {
  courseId: string;
  equipment: { id: string; name: string };
  employees: { id: string; name: string }[];
}

const emptyFinishForm = { work_done: "", hours: "", minutes: "", cost: "" };
const inputClass = "px-2 py-1.5 border-[1.5px] border-rule rounded text-xs";
const primaryButton = "px-3 py-1.5 bg-green-mid text-white text-xs font-semibold rounded-lg hover:bg-green-dark transition-colors";

function formatTime(minutes: number | null) {
  if (minutes == null) return "—";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? (m ? `${h} hr ${m} min` : `${h} hr`) : `${m} min`;
}

function shortDate(date: string) {
  return new Date(`${date}T00:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function friendlyError(message: string, action: string) {
  return message.includes("row-level security policy") ? `You don't have permission to ${action}.` : message;
}

// One-off breakdowns for a single machine, separate from the repeating
// maintenance schedule.
export default function RepairsSection({ courseId, equipment, employees }: Props) {
  const [repairs, setRepairs] = useState<Repair[]>([]);
  const [tasks, setTasks] = useState<RepairTask[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [sectionOpen, setSectionOpen] = useState(true);
  const [description, setDescription] = useState("");
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [assignForm, setAssignForm] = useState({ employee_id: "", date: "" });
  const [finishingId, setFinishingId] = useState<string | null>(null);
  const [finishForm, setFinishForm] = useState(emptyFinishForm);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const supabase = createClient();
    const { data: rows, error: loadError } = await supabase
      .from("equipment_repairs")
      .select("*")
      .eq("equipment_id", equipment.id)
      .order("created_at", { ascending: false });
    if (loadError) {
      setError(loadError.message);
      return;
    }
    const openIds = (rows ?? []).filter((r) => r.status === "open").map((r) => r.id);
    const { data: openTasks } = openIds.length
      ? await supabase
          .from("task_assignments")
          .select("id, repair_id, scheduled_date, assigned_to")
          .in("repair_id", openIds)
          .neq("status", "complete")
      : { data: [] };
    setRepairs(rows ?? []);
    setTasks(openTasks ?? []);
  }, [equipment.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the fetch resolves
    load();
  }, [load]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!description.trim()) return;
    setSaving(true);
    setError(null);
    const { error: insertError } = await createClient()
      .from("equipment_repairs")
      .insert({ course_id: courseId, equipment_id: equipment.id, description: description.trim() });
    if (insertError) {
      setError(friendlyError(insertError.message, "add repairs"));
    } else {
      setDescription("");
      setShowAdd(false);
      await load();
    }
    setSaving(false);
  }

  async function handleAssign(repair: Repair) {
    if (!assignForm.employee_id || !assignForm.date) return;
    setSaving(true);
    setError(null);
    const { data, error: insertError } = await createClient()
      .from("task_assignments")
      .insert({
        course_id: courseId,
        name: `Repair: ${equipment.name} — ${repair.description}`,
        assigned_to: assignForm.employee_id,
        scheduled_date: assignForm.date,
        priority: 1,
        icon: "🔧",
        repair_id: repair.id,
        notes: `${equipment.name}: ${repair.description}\nFinishing this task marks the repair done and records the time.`,
      })
      .select("id")
      .single();
    if (insertError) {
      setError(friendlyError(insertError.message, "assign tasks. Ask an owner, superintendent, or assistant"));
    } else {
      setAssigningId(null);
      await load();
      // Fire-and-forget push to the assignee, same as the scheduler.
      fetch("/api/tasks/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignment_id: data.id, kind: "assigned" }),
      }).catch(() => {});
    }
    setSaving(false);
  }

  // Used both to mark an open repair fixed and to edit a finished one.
  function startFinish(repair: Repair) {
    const minutes = repair.minutes_spent;
    setFinishingId(repair.id);
    setAssigningId(null);
    setError(null);
    setFinishForm({
      work_done: repair.work_done ?? "",
      hours: minutes != null && minutes >= 60 ? String(Math.floor(minutes / 60)) : "",
      minutes: minutes != null ? String(minutes % 60) : "",
      cost: repair.cost != null ? String(repair.cost) : "",
    });
  }

  async function handleFinish(e: React.FormEvent, repair: Repair) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    // Close the crew's task too, so it doesn't linger on their board.
    const task = tasks.find((t) => t.repair_id === repair.id);
    let taskLeftOpen = false;
    if (task) {
      const res = await fetch("/api/tasks/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignment_id: task.id }),
      });
      taskLeftOpen = !res.ok;
    }
    const hasTime = finishForm.hours !== "" || finishForm.minutes !== "";
    const { data, error: updateError } = await createClient()
      .from("equipment_repairs")
      .update({
        status: "done",
        work_done: finishForm.work_done.trim() || null,
        ...(hasTime
          ? { minutes_spent: Math.round(Number(finishForm.hours || 0) * 60 + Number(finishForm.minutes || 0)) }
          : {}),
        cost: finishForm.cost === "" ? null : Number(finishForm.cost),
        completed_on: repair.completed_on ?? localDateStr(),
      })
      .eq("id", repair.id)
      .select("id");
    if (updateError || !data?.length) {
      setError(updateError ? friendlyError(updateError.message, "update repairs") : "You don't have permission to update repairs.");
    } else {
      setFinishingId(null);
      await load();
      if (taskLeftOpen) setError("Repair saved, but its task is still on the crew board. Ask a manager to finish it.");
    }
    setSaving(false);
  }

  async function handleDelete(repair: Repair) {
    if (!window.confirm(`Delete the repair "${repair.description}"?`)) return;
    setError(null);
    const { data, error: deleteError } = await createClient()
      .from("equipment_repairs")
      .delete()
      .eq("id", repair.id)
      .select("id");
    if (deleteError || !data?.length) setError("You don't have permission to delete repairs.");
    else await load();
  }

  const open = repairs.filter((r) => r.status === "open");
  const done = repairs
    .filter((r) => r.status === "done")
    .sort((a, b) => (b.completed_on ?? "").localeCompare(a.completed_on ?? ""));

  function finishFormFor(repair: Repair) {
    return (
      <form onSubmit={(e) => handleFinish(e, repair)} className="flex flex-wrap items-center gap-2 bg-chalk p-3 rounded-lg mt-2">
        <input
          autoFocus
          value={finishForm.work_done}
          onChange={(e) => setFinishForm({ ...finishForm, work_done: e.target.value })}
          placeholder="What was done"
          className={`${inputClass} flex-1 min-w-[180px]`}
        />
        <span className="text-xs text-mist">Time:</span>
        <input
          type="number"
          min="0"
          value={finishForm.hours}
          onChange={(e) => setFinishForm({ ...finishForm, hours: e.target.value })}
          placeholder="Hrs"
          className={`${inputClass} w-16`}
        />
        <input
          type="number"
          min="0"
          value={finishForm.minutes}
          onChange={(e) => setFinishForm({ ...finishForm, minutes: e.target.value })}
          placeholder="Min"
          className={`${inputClass} w-16`}
        />
        <input
          type="number"
          min="0"
          step="0.01"
          value={finishForm.cost}
          onChange={(e) => setFinishForm({ ...finishForm, cost: e.target.value })}
          placeholder="Parts cost"
          className={`${inputClass} w-24`}
        />
        <button type="submit" disabled={saving} className={primaryButton}>
          Save
        </button>
        <button type="button" onClick={() => setFinishingId(null)} className="text-mist text-xs font-semibold">
          Cancel
        </button>
      </form>
    );
  }

  return (
    <div className="p-5 border-t border-rule">
      <div className="flex items-center justify-between mb-3">
        <SectionToggle
          small
          title="Repairs"
          count={`${open.length} open`}
          open={sectionOpen}
          onToggle={() => setSectionOpen((v) => !v)}
        />
        <button
          onClick={() => {
            setSectionOpen(true);
            setShowAdd((v) => !v);
          }}
          className={primaryButton}
        >
          {showAdd ? "Cancel" : "+ Add Repair"}
        </button>
      </div>
      {sectionOpen && (<>

      {error && <div className="bg-red/5 border-[1.5px] border-red/40 rounded-lg px-3 py-2 text-xs text-red mb-3">{error}</div>}

      {showAdd && (
        <form onSubmit={handleAdd} className="flex flex-wrap items-center gap-2 mb-3 bg-chalk p-3 rounded-lg">
          <input
            required
            autoFocus
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What needs fixing? e.g. Hydraulic hose leaking"
            className={`${inputClass} flex-1 min-w-[220px]`}
          />
          <button type="submit" disabled={saving} className={primaryButton}>
            Save
          </button>
        </form>
      )}

      {repairs.length === 0 && !showAdd && <div className="text-sm text-mist text-center py-4">No repairs recorded.</div>}

      {open.map((repair) => {
        const task = tasks.find((t) => t.repair_id === repair.id);
        const assignee = task ? employees.find((e) => e.id === task.assigned_to)?.name : null;
        return (
          <div key={repair.id} className="border-b border-rule last:border-0 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded font-mono bg-amber/10 text-[#92400e]">OPEN</span>
              <span className="text-sm font-medium flex-1 min-w-[160px]">{repair.description}</span>
              {task ? (
                <span className="text-xs text-mist">
                  Assigned to {assignee ?? "someone"} · {shortDate(task.scheduled_date)}
                </span>
              ) : (
                <button
                  onClick={() => {
                    setAssigningId(repair.id);
                    setFinishingId(null);
                    setAssignForm({ employee_id: "", date: localDateStr() });
                  }}
                  className="px-2 py-0.5 border-[1.5px] border-green-mid text-green-mid text-xs font-semibold rounded hover:bg-green-pale"
                >
                  Assign
                </button>
              )}
              <button
                onClick={() => startFinish(repair)}
                className="px-2 py-0.5 bg-green-mid text-white text-xs font-semibold rounded hover:bg-green-dark"
              >
                Mark fixed
              </button>
              <button onClick={() => handleDelete(repair)} className="text-mist text-xs font-semibold hover:text-red">
                Delete
              </button>
            </div>
            {assigningId === repair.id && !task && (
              <div className="flex flex-wrap items-center gap-2 bg-chalk p-3 rounded-lg mt-2">
                <select
                  value={assignForm.employee_id}
                  onChange={(e) => setAssignForm({ ...assignForm, employee_id: e.target.value })}
                  className={inputClass}
                >
                  <option value="">Choose employee…</option>
                  {employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
                <input
                  type="date"
                  value={assignForm.date}
                  onChange={(e) => setAssignForm({ ...assignForm, date: e.target.value })}
                  className={inputClass}
                />
                <button
                  onClick={() => handleAssign(repair)}
                  disabled={saving || !assignForm.employee_id || !assignForm.date}
                  className={`${primaryButton} disabled:opacity-50`}
                >
                  Assign
                </button>
                <button onClick={() => setAssigningId(null)} className="text-mist text-xs font-semibold">
                  Cancel
                </button>
              </div>
            )}
            {finishingId === repair.id && finishFormFor(repair)}
          </div>
        );
      })}

      {done.length > 0 && (
        <div className="overflow-x-auto mt-3">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-[10px] font-mono uppercase tracking-wider text-mist border-b border-rule">
                {["Fixed", "Problem", "What was done", "Time", "Cost"].map((h) => (
                  <th key={h} className="text-left py-2 pr-3 font-medium">
                    {h}
                  </th>
                ))}
                <th className="text-right py-2 font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {done.map((repair) => (
                <Fragment key={repair.id}>
                  <tr className="border-b border-rule last:border-0">
                    <td className="py-2 pr-3 text-mist whitespace-nowrap">
                      {repair.completed_on ? shortDate(repair.completed_on) : "—"}
                    </td>
                    <td className="py-2 pr-3 font-medium">{repair.description}</td>
                    <td className="py-2 pr-3 text-mist">{repair.work_done || "—"}</td>
                    <td className="py-2 pr-3 font-mono whitespace-nowrap">{formatTime(repair.minutes_spent)}</td>
                    <td className="py-2 pr-3 font-mono">{repair.cost != null ? `$${Number(repair.cost).toFixed(2)}` : "—"}</td>
                    <td className="py-2 text-right whitespace-nowrap">
                      <button onClick={() => startFinish(repair)} className="text-mist text-xs font-semibold hover:text-green-dark mr-2">
                        Edit
                      </button>
                      <button onClick={() => handleDelete(repair)} className="text-mist text-xs font-semibold hover:text-red">
                        Delete
                      </button>
                    </td>
                  </tr>
                  {finishingId === repair.id && (
                    <tr>
                      <td colSpan={6} className="pb-2">
                        {finishFormFor(repair)}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </>)}
    </div>
  );
}
