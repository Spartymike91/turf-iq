import type { SupabaseClient } from "@supabase/supabase-js";
import { sendPushToCourseMember } from "@/lib/push";
import { queuedTaskIds, type QueueTask } from "@/lib/taskQueue";
import { MOW_DIRECTIONS } from "@/lib/mowDirections";
import { CLEANUP_LAP_DIRECTIONS } from "@/lib/cleanupLapDirections";

// Courses don't store a time zone yet, and both live courses are Eastern, so
// "today" for notification timing is Eastern. When a course outside Eastern
// signs up this needs a courses.timezone column.
export const NOTIFY_TIME_ZONE = "America/New_York";

export function localToday(timeZone = NOTIFY_TIME_ZONE): string {
  return new Date().toLocaleDateString("en-CA", { timeZone });
}

export type TaskPushKind = "assigned" | "updated" | "today";

export interface TaskPushResult {
  sent: boolean;
  reason?: "not_found" | "unassigned" | "complete" | "not_today" | "no_account" | "self" | "queued";
}

function describeTask(task: {
  scheduled_date: string;
  mow_direction: string | null;
  cleanup_lap_direction: string | null;
  notes: string | null;
}): string {
  const parts: string[] = [];
  const mow = MOW_DIRECTIONS.find((d) => d.value === task.mow_direction);
  if (mow) parts.push(`Mow: ${mow.label}`);
  const lap = CLEANUP_LAP_DIRECTIONS.find((d) => d.value === task.cleanup_lap_direction);
  if (lap) parts.push(`Cleanup lap: ${lap.label}`);
  if (task.notes) parts.push(task.notes);
  const text = parts.join(" · ") || "Open the app for details.";
  return text.length > 160 ? `${text.slice(0, 160)}…` : text;
}

// Pushes one task to whoever it's assigned to — only if it's scheduled for
// today (future-dated tasks wait for the morning job; past ones are stale)
// and the assignee has an account. Records the day it was announced.
// Best-effort: sendPushToCourseMember never throws.
export async function pushTaskToAssignee(
  adminClient: SupabaseClient,
  assignmentId: string,
  kind: TaskPushKind,
  options: { skipCourseMemberId?: string } = {}
): Promise<TaskPushResult> {
  const { data: task } = await adminClient
    .from("task_assignments")
    .select("id, name, assigned_to, scheduled_date, status, mow_direction, cleanup_lap_direction, notes")
    .eq("id", assignmentId)
    .maybeSingle();
  if (!task) return { sent: false, reason: "not_found" };
  if (!task.assigned_to) return { sent: false, reason: "unassigned" };
  if (task.status === "complete") return { sent: false, reason: "complete" };
  if (task.scheduled_date !== localToday()) return { sent: false, reason: "not_today" };

  const { data: employee } = await adminClient
    .from("employees")
    .select("course_member_id, one_task_at_a_time")
    .eq("id", task.assigned_to)
    .maybeSingle();
  // Not their turn yet: pushNextTask announces it once the one before is done.
  if (employee?.one_task_at_a_time) {
    const day = await dayTasks(adminClient, task.assigned_to, task.scheduled_date);
    if (queuedTaskIds(day, new Set([task.assigned_to])).has(task.id)) return { sent: false, reason: "queued" };
  }
  const memberId = employee?.course_member_id as string | null | undefined;
  if (!memberId) return { sent: false, reason: "no_account" };
  // A manager assigning a task to themselves doesn't need a push about it.
  if (options.skipCourseMemberId && options.skipCourseMemberId === memberId) {
    return { sent: false, reason: "self" };
  }

  const title =
    kind === "updated" ? `Task updated: ${task.name}` : kind === "today" ? `Today: ${task.name}` : `New task: ${task.name}`;
  await sendPushToCourseMember(adminClient, memberId, {
    title,
    body: describeTask(task),
    url: `/tasks/status?task=${task.id}`,
    tag: `task-${task.id}`,
  });
  await adminClient.from("task_assignments").update({ notified_for_date: task.scheduled_date }).eq("id", task.id);
  return { sent: true };
}

type DayTask = QueueTask & { notified_for_date: string | null };

async function dayTasks(adminClient: SupabaseClient, employeeId: string, date: string): Promise<DayTask[]> {
  const { data } = await adminClient
    .from("task_assignments")
    .select("id, assigned_to, scheduled_date, priority, status, created_at, show_next, notified_for_date")
    .eq("assigned_to", employeeId)
    .eq("scheduled_date", date);
  return (data ?? []) as DayTask[];
}

// For someone who sees one task at a time: announces today's task whose turn
// has just come (the one before was finished, or a manager let it through).
export async function pushNextTask(
  adminClient: SupabaseClient,
  employeeId: string,
  options: { skipCourseMemberId?: string } = {}
): Promise<TaskPushResult> {
  const { data: employee } = await adminClient
    .from("employees")
    .select("one_task_at_a_time")
    .eq("id", employeeId)
    .maybeSingle();
  if (!employee?.one_task_at_a_time) return { sent: false, reason: "not_found" };

  const today = localToday();
  const day = await dayTasks(adminClient, employeeId, today);
  const hidden = queuedTaskIds(day, new Set([employeeId]));
  const next = day
    .filter((t) => t.status === "not_started" && !hidden.has(t.id) && t.notified_for_date !== today)
    .sort((a, b) => a.priority - b.priority)[0];
  return next ? pushTaskToAssignee(adminClient, next.id, "assigned", options) : { sent: false, reason: "not_found" };
}
