import type { SupabaseClient } from "@supabase/supabase-js";
import { getWeatherForCourse, type WeatherResult } from "@/lib/weather";
import { getPreEmergentStatuses, lastTargeting, type PreEmergentStatus } from "@/lib/preEmergent";
import { getCrabgrassStatus, getWhiteGrubStatus, getAbwStatus, isCoolSeasonGrass } from "@/lib/pestModels";
import { resolveGrassTypes } from "@/lib/grassTypes";
import { getDueStatus } from "@/lib/equipmentModels";
import { localToday } from "@/lib/taskNotify";

export interface TaskToday {
  id: string;
  name: string;
  priority: number;
  status: "not_started" | "in_progress" | "paused" | "complete";
  assigned_to: string | null;
  estimated_minutes: number | null;
}

export interface EquipmentIssue {
  equipmentId: string;
  equipmentName: string;
  task: string;
  status: "OVERDUE" | "DUE SOON";
  hoursRemaining: number | null;
  daysRemaining: number | null;
}

interface CourseRow {
  name: string;
  city: string | null;
  state: string | null;
  grass_type: string | null;
  grass_type_fairways: string[] | null;
  latitude: number | null;
  longitude: number | null;
}

interface DashboardData {
  weather: WeatherResult | null;
  pestApps: { applied_at: string; target: string | null; product: string }[];
  tasksToday: TaskToday[];
  equipmentIssues: EquipmentIssue[];
  // Pre-emergent applications due now with nothing logged for them yet.
  preEmergentDue: PreEmergentStatus[];
}

/**
 * The data both /api/dashboard/briefing (fast, no LLM) and
 * /api/dashboard/headline (slow, calls Anthropic) need. Shared here so the
 * headline route doesn't have to trust client-submitted data to build its
 * prompt — it re-resolves this itself. The four queries are independent of
 * each other, so they run concurrently; weather.ts's own 15-minute cache
 * means calling this twice in quick succession (once from each route) won't
 * usually re-hit external weather APIs.
 */
export async function fetchDashboardData(
  supabase: SupabaseClient,
  courseId: string,
  course: CourseRow
): Promise<DashboardData> {
  // Eastern date, same as task notifications — the server runs in UTC, whose date
  // is already "tomorrow" every evening.
  const today = localToday();

  const [weather, { data: pestApps }, { data: tasksTodayRaw }, { data: equipmentList }] = await Promise.all([
    getWeatherForCourse(supabase, {
      id: courseId,
      city: course.city,
      state: course.state,
      latitude: course.latitude,
      longitude: course.longitude,
    }).catch((error) => {
      console.error("Dashboard weather error:", error);
      return null;
    }),
    supabase
      .from("pest_applications")
      .select("applied_at, target, product")
      .eq("course_id", courseId)
      .order("applied_at", { ascending: false })
      .limit(3),
    supabase
      .from("task_assignments")
      .select("id, name, priority, status, assigned_to, estimated_minutes")
      .eq("course_id", courseId)
      .eq("scheduled_date", today),
    supabase.from("equipment").select("id, name, current_hours").eq("course_id", courseId).eq("is_active", true),
  ]);

  const equipmentIssues: EquipmentIssue[] = [];
  if (equipmentList && equipmentList.length > 0) {
    const equipmentIds = equipmentList.map((e) => e.id);
    const [{ data: scheduleItems }, { data: maintenanceLogs }] = await Promise.all([
      supabase.from("maintenance_schedule_items").select("*").in("equipment_id", equipmentIds),
      supabase.from("maintenance_log").select("*").in("equipment_id", equipmentIds),
    ]);

    for (const item of scheduleItems ?? []) {
      const eq = equipmentList.find((e) => e.id === item.equipment_id);
      if (!eq) continue;
      const due = getDueStatus(item, eq, maintenanceLogs ?? []);
      if (due.status !== "OK") {
        equipmentIssues.push({
          equipmentId: eq.id,
          equipmentName: eq.name,
          task: item.task,
          status: due.status,
          hoursRemaining: due.hoursRemaining,
          daysRemaining: due.daysRemaining,
        });
      }
    }
  }

  let preEmergentDue: PreEmergentStatus[] = [];
  if (weather?.soil) {
    const due = getPreEmergentStatuses(weather.soil.daily, weather.soil.today).filter((s) => s.action);
    if (due.length > 0) {
      const { data: seasonApps } = await supabase
        .from("pest_applications")
        .select("applied_at, target")
        .eq("course_id", courseId)
        .gte("applied_at", `${today.slice(0, 4)}-01-01`)
        .not("target", "is", null);
      preEmergentDue = due.filter((s) => !lastTargeting(seasonApps ?? [], s));
    }
  }

  return {
    preEmergentDue,
    weather,
    pestApps: pestApps ?? [],
    tasksToday: tasksTodayRaw ?? [],
    equipmentIssues,
  };
}

/** Builds the same prompt text the old combined route sent to Claude. */
export function buildPromptSections(course: CourseRow, data: DashboardData): string[] {
  const { weather, pestApps, tasksToday, equipmentIssues } = data;
  const promptSections: string[] = [
    `COURSE: ${course.name}, ${course.city ?? "—"}, ${course.state ?? "—"} · ${course.grass_type ?? "grass type not set"}`,
  ];

  if (weather) {
    const { dollarSpot, pythium, brownPatch } = weather.diseaseRisk;
    promptSections.push(
      `WEATHER: ${weather.current.tempF}°F (${weather.current.description}), high ${weather.current.highF}°F / low ${weather.current.lowF}°F, humidity ${weather.current.humidity ?? "—"}%
DISEASE RISK: Dollar Spot ${dollarSpot.probabilityPct.toFixed(1)}% (action threshold ${dollarSpot.actionThresholdPct}%, currently ${dollarSpot.probabilityPct >= dollarSpot.actionThresholdPct ? "ABOVE" : "below"} it) · Pythium Blight ${pythium.elevated ? "conditions MET" : "not elevated"} · Brown Patch ${brownPatch.elevated ? "conditions MET" : "not elevated"}`
    );

    const gdd = weather.agronomics.gddSeasonToDate;
    const crabgrass = getCrabgrassStatus(gdd);
    const whiteGrub = getWhiteGrubStatus(gdd);
    const pestLines = [`PEST/WEED (GDD ${gdd.toFixed(1)}): Crabgrass — ${crabgrass.stage}. White Grub — ${whiteGrub.stage}.`];
    if (isCoolSeasonGrass(resolveGrassTypes(course.grass_type_fairways, course.grass_type))) {
      const abw = getAbwStatus(gdd);
      pestLines.push(`Annual Bluegrass Weevil — ${abw.stage}.`);
    }
    if (weather.soil) {
      for (const s of getPreEmergentStatuses(weather.soil.daily, weather.soil.today)) {
        pestLines.push(`${s.name} pre-emergent — ${s.stage}${data.preEmergentDue.some((d) => d.weed === s.weed) ? " (nothing logged yet)" : ""}.`);
      }
    }
    promptSections.push(pestLines.join(" "));
  } else {
    promptSections.push("WEATHER: unavailable right now.");
  }

  if (pestApps.length > 0) {
    promptSections.push(
      `RECENT APPLICATIONS: ${pestApps.map((a) => `${a.target ? `${a.target} (${a.product})` : a.product} on ${new Date(a.applied_at).toLocaleDateString()}`).join("; ")}`
    );
  } else {
    promptSections.push("RECENT APPLICATIONS: none logged.");
  }

  if (tasksToday.length > 0) {
    promptSections.push(
      `TODAY'S TASKS: ${tasksToday.map((t) => `"${t.name}" (task ${t.priority}, ${t.status})`).join("; ")}`
    );
  } else {
    promptSections.push("TODAY'S TASKS: none scheduled.");
  }

  promptSections.push(
    equipmentIssues.length > 0
      ? `EQUIPMENT ISSUES: ${equipmentIssues.map((i) => `${i.equipmentName} — ${i.task} (${i.status})`).join("; ")}`
      : "EQUIPMENT ISSUES: none."
  );

  return promptSections;
}
