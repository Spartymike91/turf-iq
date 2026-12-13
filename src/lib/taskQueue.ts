// "One task at a time": for employees set that way, later tasks stay out of
// sight until the ones before them are finished.

export interface QueueTask {
  id: string;
  assigned_to: string | null;
  scheduled_date: string;
  priority: number;
  status: string;
  created_at?: string | null;
  // A manager let the next task through without this one being finished.
  show_next?: boolean | null;
}

const order = (a: QueueTask, b: QueueTask) =>
  a.priority - b.priority || (a.created_at ?? "").localeCompare(b.created_at ?? "") || a.id.localeCompare(b.id);

// Ids of the tasks still waiting their turn. Anything finished or already
// started is never hidden.
export function queuedTaskIds(tasks: QueueTask[], oneAtATime: Set<string>): Set<string> {
  const hidden = new Set<string>();
  const blocked = new Set<string>();
  for (const t of [...tasks].sort(order)) {
    if (!t.assigned_to || !oneAtATime.has(t.assigned_to) || t.status === "complete") continue;
    const key = `${t.assigned_to}|${t.scheduled_date}`;
    if (blocked.has(key) && t.status === "not_started") hidden.add(t.id);
    if (!t.show_next) blocked.add(key);
  }
  return hidden;
}
