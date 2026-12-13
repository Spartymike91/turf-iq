import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveCourseIdServer } from "@/lib/supabase/course-context.server";
import { canManageAssignment } from "@/lib/taskPermissions";
import { upsertTaskLaborExpense } from "@/lib/taskLabor";
import { localToday, pushNextTask } from "@/lib/taskNotify";

const MATERIALS_CATEGORY = "Materials & Supplies";

async function findOrCreateCategory(
  adminClient: ReturnType<typeof createAdminClient>,
  courseId: string,
  name: string,
  fiscalYear: number
) {
  const { data: existing } = await adminClient
    .from("budget_categories")
    .select("id")
    .eq("course_id", courseId)
    .eq("name", name)
    .eq("fiscal_year", fiscalYear)
    .maybeSingle();
  if (existing) return existing.id as string;

  const { data: created, error } = await adminClient
    .from("budget_categories")
    .insert({ course_id: courseId, name, fiscal_year: fiscalYear, annual_budget: 0 })
    .select("id")
    .single();
  if (error) throw error;
  return created.id as string;
}

export async function POST(request: NextRequest) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const context = await resolveCourseIdServer(supabase, user);
  if (!context) {
    return NextResponse.json({ error: "No course found for this user." }, { status: 404 });
  }
  const courseId = context.courseId;

  const { assignment_id, materials_cost, materials_note, quality_rating } = (await request.json()) as {
    assignment_id?: string;
    materials_cost?: number;
    materials_note?: string;
    quality_rating?: number;
  };
  if (!assignment_id) {
    return NextResponse.json({ error: "assignment_id is required." }, { status: 400 });
  }
  if (quality_rating != null && (quality_rating < 1 || quality_rating > 5)) {
    return NextResponse.json({ error: "quality_rating must be between 1 and 5." }, { status: 400 });
  }

  const adminClient = createAdminClient();

  const { data: assignment, error: fetchError } = await adminClient
    .from("task_assignments")
    .select("*")
    .eq("id", assignment_id)
    .eq("course_id", courseId)
    .single();
  if (fetchError || !assignment) {
    return NextResponse.json({ error: "Task assignment not found." }, { status: 404 });
  }

  const allowed = await canManageAssignment(
    supabase,
    adminClient,
    user.id,
    courseId,
    context.isAdminView,
    assignment.assigned_to
  );
  if (!allowed) {
    return NextResponse.json({ error: "You can only complete tasks assigned to you." }, { status: 403 });
  }

  const completedAt = new Date();

  // If the task is still paused when Complete is hit (no forced resume-first
  // requirement), fold the trailing open pause interval in as if it had
  // just been resumed — otherwise that final stretch would incorrectly
  // count as worked time in the labor-cost calc below.
  const finalPausedMinutes =
    Number(assignment.paused_minutes ?? 0) +
    (assignment.status === "paused" && assignment.paused_at
      ? Math.max(0, (completedAt.getTime() - new Date(assignment.paused_at).getTime()) / 60000)
      : 0);

  // A manual override (see taskDuration.ts's actualMinutesFor) always wins
  // over the raw timestamp math — set proactively before Complete is even
  // clicked (e.g. the crew forgot to pause during a delay), it should still
  // be respected here rather than silently discarded.
  const actualMinutes =
    assignment.actual_minutes_override != null
      ? Number(assignment.actual_minutes_override)
      : assignment.started_at
        ? Math.max(0, (completedAt.getTime() - new Date(assignment.started_at).getTime()) / 60000 - finalPausedMinutes)
        : null;

  const { data: updated, error: updateError } = await adminClient
    .from("task_assignments")
    .update({
      status: "complete",
      completed_at: completedAt.toISOString(),
      paused_at: null,
      paused_minutes: finalPausedMinutes,
      ...(quality_rating != null ? { quality_rating } : {}),
    })
    .eq("id", assignment_id)
    .select()
    .single();
  if (updateError) {
    return NextResponse.json({ error: updateError.message }, { status: 500 });
  }

  const fiscalYear = completedAt.getFullYear();
  const todayStr = completedAt.toISOString().slice(0, 10);

  let materialsExpense = null;

  // Labor cost: only computable if we have a real duration (either the
  // override, or an actual elapsed start time) and an assigned employee
  // with a pay rate on file — upsertTaskLaborExpense silently no-ops
  // otherwise rather than guessing.
  const laborExpense =
    actualMinutes != null
      ? await upsertTaskLaborExpense(adminClient, courseId, updated, actualMinutes, todayStr)
      : null;

  if (materials_cost && materials_cost > 0) {
    const { data: existingMaterials } = await adminClient
      .from("expenses")
      .select("id")
      .eq("task_assignment_id", assignment_id)
      .eq("source", "task_materials")
      .maybeSingle();

    if (!existingMaterials) {
      const categoryId = await findOrCreateCategory(adminClient, courseId, MATERIALS_CATEGORY, fiscalYear);
      const { data: inserted, error: insertError } = await adminClient
        .from("expenses")
        .insert({
          course_id: courseId,
          category_id: categoryId,
          amount: materials_cost,
          description: materials_note || `${assignment.name} materials`,
          expense_date: todayStr,
          task_assignment_id: assignment_id,
          source: "task_materials",
        })
        .select()
        .single();
      if (!insertError) materialsExpense = inserted;
    }
  }

  const maintenanceLog = assignment.maintenance_item_id
    ? await logEquipmentService(adminClient, courseId, updated)
    : null;

  if (assignment.repair_id) {
    await finishRepair(adminClient, courseId, assignment.repair_id, actualMinutes);
  }

  if (updated.assigned_to) {
    await pushNextTask(adminClient, updated.assigned_to).catch((err) => console.error("next task push error:", err));
  }

  return NextResponse.json({ assignment: updated, laborExpense, materialsExpense, maintenanceLog });
}

// A task made from a repair marks it done with the time worked. A repair that
// was already marked fixed keeps what was entered. Never fails the completion.
async function finishRepair(
  adminClient: ReturnType<typeof createAdminClient>,
  courseId: string,
  repairId: string,
  actualMinutes: number | null
) {
  const { error } = await adminClient
    .from("equipment_repairs")
    .update({
      status: "done",
      completed_on: localToday(),
      minutes_spent: actualMinutes != null ? Math.round(actualMinutes) : null,
    })
    .eq("id", repairId)
    .eq("course_id", courseId)
    .eq("status", "open");
  if (error) console.error("equipment repair completion error:", error);
}

// A task made from an equipment schedule item ("Assign" on the Equipment
// page) records the service when it is finished, so the overdue status clears
// on its own. Hours are the machine's current meter reading. Never fails the
// completion: the task is already marked done.
async function logEquipmentService(
  adminClient: ReturnType<typeof createAdminClient>,
  courseId: string,
  assignment: { id: string; maintenance_item_id: string; assigned_to: string | null }
) {
  try {
    const { data: item } = await adminClient
      .from("maintenance_schedule_items")
      .select("task, equipment(id, course_id, current_hours)")
      .eq("id", assignment.maintenance_item_id)
      .maybeSingle();
    const equipment = item?.equipment as unknown as { id: string; course_id: string; current_hours: number } | null;
    if (!item || !equipment || equipment.course_id !== courseId) return null;

    const { data: employee } = assignment.assigned_to
      ? await adminClient.from("employees").select("name").eq("id", assignment.assigned_to).maybeSingle()
      : { data: null };

    const { data, error } = await adminClient
      .from("maintenance_log")
      .insert({
        equipment_id: equipment.id,
        task: item.task,
        performed_at: localToday(),
        hours_at_service: equipment.current_hours,
        notes: employee?.name ? `Done by ${employee.name} (assigned task)` : "Done as an assigned task",
        task_assignment_id: assignment.id,
      })
      .select()
      .single();
    // 23505: already logged for this task (finished twice) — nothing to do.
    if (error && error.code !== "23505") console.error("equipment service log error:", error);
    return data ?? null;
  } catch (err) {
    console.error("equipment service log error:", err);
    return null;
  }
}
