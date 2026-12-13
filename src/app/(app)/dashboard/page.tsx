"use client";

import { useState, useEffect, useRef, useCallback, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { resolveCourseIdClient } from "@/lib/supabase/course-context";
import StatChip from "@/components/ui/StatChip";
import AlertBanner from "@/components/ui/AlertBanner";
import CrewDashboard from "@/components/dashboard/CrewDashboard";
import { hasModulePermission } from "@/lib/planAccess";
import type { WeatherResult } from "@/lib/weather";

const CREW_ROLES = ["crew", "crew_lead"];

interface TaskToday {
  id: string;
  name: string;
  priority: number;
  status: "not_started" | "in_progress" | "paused" | "complete";
  assigned_to: string | null;
  estimated_minutes: number | null;
}

interface EquipmentIssue {
  equipmentId: string;
  equipmentName: string;
  task: string;
  status: "OVERDUE" | "DUE SOON";
  hoursRemaining: number | null;
  daysRemaining: number | null;
}

interface Briefing {
  preEmergentDue?: { weed: string; name: string; stage: string; detail: string }[];
  weather: WeatherResult | null;
  tasksToday: TaskToday[];
  equipmentIssues: EquipmentIssue[];
  generatedAt: string;
}

interface Employee {
  id: string;
  name: string;
}

// Turns each machine name mentioned in AI text (e.g. "Greens Mower #1") into a
// link that opens that machine on the Equipment page, ready to Assign or Mark done.
function linkEquipmentNames(text: string, issues: EquipmentIssue[]): ReactNode {
  const byName = new Map<string, string>();
  for (const i of issues) if (i.equipmentId && i.equipmentName.trim()) byName.set(i.equipmentName, i.equipmentId);
  if (byName.size === 0) return text;
  // Longest first so "Greens Mower #10" wins over "Greens Mower #1".
  const names = [...byName.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(pattern).map((part, i) => {
    const id = [...byName.entries()].find(([n]) => n.toLowerCase() === part.toLowerCase())?.[1];
    return id ? (
      <Link key={i} href={`/equipment?equipment=${id}`} className="underline underline-offset-2 hover:opacity-80">
        {part}
      </Link>
    ) : (
      part
    );
  });
}

export default function DashboardPage() {
  const router = useRouter();
  const [courseId, setCourseId] = useState<string | null>(null);
  const [courseName, setCourseName] = useState("");
  const [isCrewView, setIsCrewView] = useState(false);
  const [checking, setChecking] = useState(true);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const [tasks, setTasks] = useState<TaskToday[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [headline, setHeadline] = useState<string | null>(null);
  const [focusItems, setFocusItems] = useState<string[]>([]);
  const [headlineLoading, setHeadlineLoading] = useState(true);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fast path: weather, today's tasks, equipment issues — no LLM call, so
  // this is what the page waits on before rendering.
  const loadBriefing = useCallback(async () => {
    try {
      const res = await fetch("/api/dashboard/briefing");
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load today's briefing.");
      } else {
        setBriefing(data);
        setTasks(data.tasksToday ?? []);
        setError(null);
      }
    } catch {
      setError("Unable to load today's briefing.");
    }
  }, []);

  // Slow path: the AI-generated headline/focus items. Fetched separately so
  // it never blocks the rest of the dashboard from rendering — the banner
  // just shows a neutral placeholder until this resolves.
  const loadHeadline = useCallback(async () => {
    setHeadlineLoading(true);
    try {
      const res = await fetch("/api/dashboard/headline");
      const data = await res.json();
      if (res.ok) {
        setHeadline(data.headline ?? null);
        setFocusItems(data.focusItems ?? []);
      }
    } catch {
      // Best-effort — banner just keeps its neutral placeholder.
    }
    setHeadlineLoading(false);
  }, []);

  useEffect(() => {
    async function load() {
      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      const context = await resolveCourseIdClient(supabase, user);

      if (!context) {
        setChecking(false);
        return;
      }
      setCourseId(context.courseId);

      // Course name and role are both always needed and neither depends on
      // the other — fetch them together instead of one after another.
      const [{ data: course }, membershipResult] = await Promise.all([
        supabase.from("courses").select("name").eq("id", context.courseId).single(),
        !context.isAdminView && user
          ? supabase
              .from("course_members")
              .select("role, allowed_modules")
              .eq("user_id", user.id)
              .eq("course_id", context.courseId)
              .maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      setCourseName(course?.name ?? "");
      const role: string | null = membershipResult.data?.role ?? null;

      // Crew and crew leads land on the Live Status board instead — unless
      // they've been specifically restricted from it, in which case they
      // fall back to the simplified CrewDashboard below (unchanged from
      // before this board existed). Left `checking` true through the
      // redirect so CrewDashboard never flashes first.
      if (role && CREW_ROLES.includes(role)) {
        const allowedModules = membershipResult.data?.allowed_modules ?? null;
        if (hasModulePermission(allowedModules, "/tasks/status")) {
          router.replace("/tasks/status");
          return;
        }
        setIsCrewView(true);
        setChecking(false);
        return;
      }

      const { data: emp } = await supabase.from("employees").select("id, name").eq("course_id", context.courseId);
      setEmployees(emp ?? []);

      await loadBriefing();
      setChecking(false);
      // Fire-and-forget — the page is already usable with real data; the AI
      // headline fills in whenever it's ready instead of holding up the rest.
      loadHeadline();
    }
    load();

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function scheduleRefresh() {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      loadBriefing();
      loadHeadline();
    }, 1500);
  }

  async function toggleTask(task: TaskToday) {
    const completing = task.status !== "complete";
    const previous = tasks;
    setTasks((prev) =>
      prev.map((t) => (t.id === task.id ? { ...t, status: completing ? "complete" : "not_started" } : t))
    );

    const supabase = createClient();
    const updates = completing
      ? { status: "complete", completed_at: new Date().toISOString() }
      : { status: "not_started", completed_at: null };

    const { data, error: updateError } = await supabase
      .from("task_assignments")
      .update(updates)
      .eq("id", task.id)
      .select()
      .single();

    if (updateError) {
      setTasks(previous);
      setError(updateError.message);
    } else if (data) {
      setTasks((prev) => prev.map((t) => (t.id === data.id ? data : t)));
      scheduleRefresh();
      if (completing) {
        fetch("/api/tasks/notify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assignment_id: data.id, kind: "next" }),
        }).catch(() => {});
      }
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
        <div className="text-sm text-mist">Set up your course profile first.</div>
      </div>
    );
  }

  if (isCrewView) {
    return <CrewDashboard courseId={courseId} courseName={courseName} />;
  }

  const weather = briefing?.weather ?? null;
  const equipmentIssues = briefing?.equipmentIssues ?? [];
  const openTasksCount = tasks.filter((t) => t.status !== "complete").length;
  // One machine with issues → open it directly; otherwise open the Equipment page.
  const issueMachineIds = [...new Set(equipmentIssues.map((i) => i.equipmentId).filter(Boolean))];
  const equipmentLinkHref = issueMachineIds.length === 1 ? `/equipment?equipment=${issueMachineIds[0]}` : "/equipment";
  const anyOverdueEquipment = equipmentIssues.some((i) => i.status === "OVERDUE");
  const anyDueSoonEquipment = equipmentIssues.some((i) => i.status === "DUE SOON");
  const dollarSpot = weather?.diseaseRisk.dollarSpot;
  const dollarSpotAboveThreshold = dollarSpot ? dollarSpot.probabilityPct >= dollarSpot.actionThresholdPct : false;
  const diseaseElevated = weather ? weather.diseaseRisk.pythium.elevated || weather.diseaseRisk.brownPatch.elevated : false;
  const highPriorityOpen = tasks.some((t) => t.priority === 1 && t.status !== "complete");

  let bannerVariant: "red" | "amber" | "blue" = "blue";
  if (anyOverdueEquipment || dollarSpotAboveThreshold) {
    bannerVariant = "red";
  } else if (anyDueSoonEquipment || diseaseElevated || highPriorityOpen) {
    bannerVariant = "amber";
  }

  return (
    <>
      <div>
        <div className="font-mono text-[10px] uppercase tracking-widest text-green-forest mb-1">
          Daily Dashboard
        </div>
        <div className="font-serif text-2xl text-green-dark">
          {new Date().toLocaleDateString("en-US", {
            weekday: "long",
            month: "long",
            day: "numeric",
            year: "numeric",
          })}
        </div>
        <div className="text-[13px] text-mist mt-1">
          {courseName}
          {weather ? ` · ${weather.location.city}, ${weather.location.state}` : ""}
        </div>
      </div>

      {error && (
        <div className="bg-red/5 border-[1.5px] border-red/40 rounded-lg px-4 py-2 text-xs text-red">{error}</div>
      )}

      <AlertBanner
        variant={bannerVariant}
        icon={bannerVariant === "red" ? "⚠️" : bannerVariant === "amber" ? "⚠️" : "🌱"}
        title={headline ? linkEquipmentNames(headline, equipmentIssues) : headlineLoading ? "Analyzing today's conditions…" : "Today's briefing"}
        body="Generated by the AI Agronomist from today's live weather, disease risk, and task data."
      />

      {briefing?.preEmergentDue?.map((s) => (
        <AlertBanner
          key={s.weed}
          variant="amber"
          icon="🌿"
          title={
            <Link href="/turf-health" className="underline underline-offset-2">
              {s.name} pre-emergent: {s.stage}
            </Link>
          }
          body={s.detail}
        />
      ))}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatChip
          label="Today's High"
          value={weather ? String(weather.current.highF) : "—"}
          unit="°F"
          sub={weather ? `Low ${weather.current.lowF}°F` : "Weather unavailable"}
        />
        <StatChip
          label="GDD Today"
          value={weather ? `+${weather.agronomics.gddToday.toFixed(1)}` : "—"}
          sub={weather ? `${weather.agronomics.gddSeasonToDate.toFixed(0)} season to date` : "—"}
          valueColor="#2d6a4f"
        />
        <StatChip
          label="Open Tasks Today"
          value={String(openTasksCount)}
          sub={`of ${tasks.length} scheduled`}
          tag={openTasksCount > 0 ? "Open" : "All done"}
          tagColor={openTasksCount > 0 ? "amber" : "ok"}
        />
        <Link
          href={equipmentLinkHref}
          className="block rounded-lg hover:ring-2 hover:ring-green-bright/60 transition-shadow"
          title="Open the Equipment page"
        >
          <StatChip
            label="Equipment Needing Attention"
            value={String(equipmentIssues.length)}
            sub={equipmentIssues.length > 0 ? "Overdue or due soon" : "All current"}
            tag={anyOverdueEquipment ? "Overdue" : equipmentIssues.length > 0 ? "Due soon" : "Clear"}
            tagColor={anyOverdueEquipment ? "warn" : equipmentIssues.length > 0 ? "amber" : "ok"}
          />
        </Link>
      </div>

      {weather && (
        <div>
          <div className="font-serif text-[17px] text-green-dark mb-3">7-Day Forecast</div>
          <div className="grid grid-cols-7 gap-2">
            {weather.forecast.map((day, i) => (
              <div
                key={i}
                className={`border-[1.5px] rounded-[7px] px-1.5 py-2.5 text-center ${
                  day.isToday ? "bg-green-dark border-green-dark" : "bg-white border-rule"
                }`}
              >
                <div
                  className={`text-[10px] font-semibold uppercase tracking-wide mb-1.5 ${
                    day.isToday ? "text-white/60" : "text-mist"
                  }`}
                >
                  {day.dow}
                </div>
                <div className="text-xl mb-1.5">{day.icon}</div>
                <div className={`text-sm font-bold ${day.isToday ? "text-white" : "text-ink"}`}>{day.hiF}°</div>
                <div className={`text-[11px] ${day.isToday ? "text-white/50" : "text-mist"}`}>{day.loF}°</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {focusItems.length > 0 ? (
        <div className="bg-white border-[1.5px] border-rule rounded-[10px] p-5">
          <div className="font-serif text-lg text-green-dark mb-3">Today&apos;s Focus</div>
          <ul className="flex flex-col gap-2">
            {focusItems.map((item, i) => (
              <li key={i} className="flex items-start gap-2 text-sm text-ink">
                <span className="text-green-mid mt-0.5">•</span>
                <span>{linkEquipmentNames(item, equipmentIssues)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        headlineLoading && (
          <div className="bg-white border-[1.5px] border-rule rounded-[10px] p-5">
            <div className="font-serif text-lg text-green-dark mb-3">Today&apos;s Focus</div>
            <div className="text-sm text-mist">Generating…</div>
          </div>
        )
      )}

      <div className="bg-white border-[1.5px] border-rule rounded-[10px] overflow-hidden shrink-0">
        <div className="px-5 py-4 border-b-[1.5px] border-rule font-serif text-lg text-green-dark">
          Today&apos;s Tasks
        </div>
        {tasks.length === 0 ? (
          <div className="p-10 text-center text-sm text-mist">No tasks scheduled for today.</div>
        ) : (
          <div className="divide-y divide-rule">
            {tasks.map((t) => {
              const complete = t.status === "complete";
              return (
                <label
                  key={t.id}
                  className="flex items-center gap-3 px-5 py-3 cursor-pointer hover:bg-chalk"
                >
                  <input
                    type="checkbox"
                    checked={complete}
                    onChange={() => toggleTask(t)}
                    className="w-4 h-4 accent-[#2d6a4f]"
                  />
                  <span className={`flex-1 text-sm ${complete ? "text-mist line-through" : "text-ink"}`}>
                    {t.name}
                  </span>
                  <span className="text-xs text-mist">
                    {employees.find((e) => e.id === t.assigned_to)?.name ?? "Unassigned"}
                  </span>
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded font-mono bg-green-pale text-green-mid">
                    TASK {t.priority}
                  </span>
                </label>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
