// Pre-emergent timing for goosegrass (spring) and annual bluegrass / Poa annua
// (fall), from daily average soil temperature about 2 inches down. No I/O.
//
// Goosegrass germinates once soil holds roughly 60–65°F (USGA Green Section,
// Michigan State, UF/IFAS). Annual bluegrass starts germinating in late summer
// as soil falls below about 70°F (University of Georgia, UC IPM).

export interface SoilDay {
  date: string; // YYYY-MM-DD, course local time
  avgF: number;
}

export interface PreEmergentStatus {
  weed: "goosegrass" | "poa";
  name: string;
  stage: string;
  detail: string;
  // Something to do now, worth an alert.
  action: boolean;
  soilF: number;
  // Applications logged on or after this date count toward the current window.
  windowStart: string;
}

const GOOSEGRASS_APPLY_F = 60;
const GOOSEGRASS_GERMINATE_F = 65;
const POA_GERMINATE_F = 70;
const POA_WARNING_F = 75;

// Matches an application's target text, so a logged spray can be recognized.
export const WEED_TARGET_PATTERN: Record<PreEmergentStatus["weed"], RegExp> = {
  goosegrass: /goose ?grass/i,
  poa: /\bpoa\b|annual blue ?grass/i,
};

export function lastTargeting<T extends { target: string | null; applied_at: string }>(
  applications: T[],
  status: PreEmergentStatus
): T | undefined {
  return applications
    .filter((a) => a.applied_at.slice(0, 10) >= status.windowStart && WEED_TARGET_PATTERN[status.weed].test(a.target ?? ""))
    .sort((a, b) => b.applied_at.localeCompare(a.applied_at))[0];
}

// Three-day trailing average, so one odd day doesn't move the call.
function smoothed(days: SoilDay[], index: number): number {
  const slice = days.slice(Math.max(0, index - 2), index + 1);
  return slice.reduce((sum, d) => sum + d.avgF, 0) / slice.length;
}

function friendlyDate(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// First forecast day on which the smoothed temperature satisfies `test`.
function forecastDate(days: SoilDay[], todayIndex: number, test: (f: number) => boolean): string | null {
  for (let i = todayIndex + 1; i < days.length; i++) {
    if (test(smoothed(days, i))) return days[i].date;
  }
  return null;
}

export function getPreEmergentStatuses(days: SoilDay[], today: string): PreEmergentStatus[] {
  let todayIndex = -1;
  days.forEach((d, i) => {
    if (d.date <= today) todayIndex = i;
  });
  if (todayIndex < 0) return [];

  const soilF = smoothed(days, todayIndex);
  const soil = `Soil is averaging ${soilF.toFixed(0)}°F.`;
  const year = today.slice(0, 4);
  const month = Number(today.slice(5, 7));
  return [goosegrass(), poa()];

  function goosegrass(): PreEmergentStatus {
    const base = { weed: "goosegrass" as const, name: "Goosegrass", soilF, windowStart: `${year}-01-01` };
    if (month >= 8) {
      return { ...base, stage: "Next window: spring", detail: `Watch for soil warming to ${GOOSEGRASS_APPLY_F}°F next year.`, action: false };
    }
    if (soilF >= GOOSEGRASS_GERMINATE_F) {
      return month <= 5
        ? {
            ...base,
            stage: "Germination likely underway",
            detail: `${soil} A follow-up application is often needed for goosegrass. Scout for breakthrough.`,
            action: true,
          }
        : { ...base, stage: "Spring window has passed", detail: `${soil} Handle any goosegrass with a post-emergent.`, action: false };
    }
    if (soilF >= GOOSEGRASS_APPLY_F) {
      return {
        ...base,
        stage: "Apply now",
        detail: `${soil} Goosegrass starts germinating at about ${GOOSEGRASS_APPLY_F}–${GOOSEGRASS_GERMINATE_F}°F.`,
        action: true,
      };
    }
    const due = forecastDate(days, todayIndex, (f) => f >= GOOSEGRASS_APPLY_F);
    if (due) {
      return {
        ...base,
        stage: "Due soon",
        detail: `${soil} Forecast to reach ${GOOSEGRASS_APPLY_F}°F around ${friendlyDate(due)}.`,
        action: true,
      };
    }
    return { ...base, stage: "Not yet", detail: `${soil} Apply as it nears ${GOOSEGRASS_APPLY_F}°F.`, action: false };
  }

  function poa(): PreEmergentStatus {
    const base = { weed: "poa" as const, name: "Poa annua", soilF, windowStart: `${year}-07-01` };
    if (month < 7) {
      return { ...base, stage: "Next window: late summer", detail: `Watch for soil cooling toward ${POA_GERMINATE_F}°F.`, action: false };
    }
    if (month === 12) {
      return {
        ...base,
        stage: "Fall window has passed",
        detail: `${soil} Poa germinates through the cool months, so scout and consider a follow-up or post-emergent.`,
        action: false,
      };
    }
    if (soilF <= POA_GERMINATE_F) {
      return {
        ...base,
        stage: "Germination likely underway",
        detail: `${soil} If nothing is down yet, use a product with post-emergent activity. A follow-up is often recommended.`,
        action: month <= 10,
      };
    }
    const due = forecastDate(days, todayIndex, (f) => f <= POA_GERMINATE_F);
    const dueText = due ? ` Forecast to reach ${POA_GERMINATE_F}°F around ${friendlyDate(due)}.` : "";
    if (soilF <= POA_WARNING_F) {
      return { ...base, stage: "Apply now", detail: `${soil} Get it down before soil drops to ${POA_GERMINATE_F}°F.${dueText}`, action: true };
    }
    if (due) return { ...base, stage: "Due soon", detail: `${soil}${dueText}`, action: true };
    return { ...base, stage: "Not yet", detail: `${soil} Apply before it cools to ${POA_GERMINATE_F}°F.`, action: false };
  }
}
