import { localDateStr } from "@/lib/localDate";

export const MAX_SERIES_DAYS = 90;

// Every date from start to end (both included, "YYYY-MM-DD"), leaving out
// Saturdays and/or Sundays unless asked for. Stops one past the limit so the
// caller can tell the range was too long.
export function datesInRange(start: string, end: string, include: { saturdays: boolean; sundays: boolean }): string[] {
  const dates: string[] = [];
  if (!start || !end) return dates;
  const day = new Date(`${start}T12:00:00`);
  while (dates.length <= MAX_SERIES_DAYS) {
    const date = localDateStr(day);
    if (date > end) break;
    const weekday = day.getDay();
    if ((weekday !== 6 || include.saturdays) && (weekday !== 0 || include.sundays)) dates.push(date);
    day.setDate(day.getDate() + 1);
  }
  return dates;
}

export function shortDay(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
