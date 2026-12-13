"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";

export interface SprinklerHead {
  id: string;
  lat: number;
  lng: number;
  note: string;
}

const PAGE = 1000;

function explain(message: string) {
  return message.includes("row-level security policy") ? "Only an owner, superintendent or assistant can change sprinkler heads." : message;
}

// Data and actions for the sprinkler layer. Loads the first time it's switched on.
export function useSprinklers(courseId: string | null, memberId: string | null, active: boolean) {
  const [heads, setHeads] = useState<SprinklerHead[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Newest first, for Undo. Only heads added since the page opened.
  const [added, setAdded] = useState<string[]>([]);

  useEffect(() => {
    if (!active || loaded || !courseId) return;
    async function load() {
      const supabase = createClient();
      const all: SprinklerHead[] = [];
      // Supabase returns at most 1,000 rows at a time.
      for (let from = 0; ; from += PAGE) {
        const { data, error: loadError } = await supabase
          .from("sprinkler_heads")
          .select("id, lat, lng, note")
          .eq("course_id", courseId)
          .order("created_at")
          .order("id")
          .range(from, from + PAGE - 1);
        if (loadError) {
          setError(loadError.message);
          return;
        }
        all.push(...(data ?? []).map((h) => ({ ...h, lat: Number(h.lat), lng: Number(h.lng) })));
        if (!data || data.length < PAGE) break;
      }
      setHeads(all);
      setLoaded(true);
    }
    load();
  }, [active, loaded, courseId]);

  const add = useCallback(
    async (lat: number, lng: number) => {
      if (!courseId) return;
      setError(null);
      const { data, error: insertError } = await createClient()
        .from("sprinkler_heads")
        .insert({ course_id: courseId, lat, lng, created_by: memberId })
        .select("id, lat, lng, note")
        .single();
      if (insertError || !data) {
        setError(explain(insertError?.message ?? "Couldn't add the head."));
        return;
      }
      setHeads((prev) => [...prev, { ...data, lat: Number(data.lat), lng: Number(data.lng) }]);
      setAdded((prev) => [data.id, ...prev]);
    },
    [courseId, memberId]
  );

  const update = useCallback(async (id: string, changes: Partial<Omit<SprinklerHead, "id">>) => {
    setError(null);
    const { data, error: updateError } = await createClient().from("sprinkler_heads").update(changes).eq("id", id).select("id");
    if (updateError || !data?.length) {
      setError(explain(updateError?.message ?? "Only an owner, superintendent or assistant can change sprinkler heads."));
      // Redraw from what's saved, so a dragged head snaps back.
      setHeads((prev) => [...prev]);
      return false;
    }
    setHeads((prev) => prev.map((h) => (h.id === id ? { ...h, ...changes } : h)));
    return true;
  }, []);

  const remove = useCallback(async (id: string) => {
    setError(null);
    const { data, error: deleteError } = await createClient().from("sprinkler_heads").delete().eq("id", id).select("id");
    if (deleteError || !data?.length) {
      setError(explain(deleteError?.message ?? "Only an owner, superintendent or assistant can change sprinkler heads."));
      return false;
    }
    setHeads((prev) => prev.filter((h) => h.id !== id));
    setAdded((prev) => prev.filter((a) => a !== id));
    return true;
  }, []);

  return { heads, loaded, error, add, update, remove, undoId: added[0] ?? null };
}

// The note box that opens on a head.
export function SprinklerPopup({
  head,
  readOnly,
  style,
  onSave,
  onDelete,
  onClose,
}: {
  head: SprinklerHead;
  readOnly?: boolean;
  style: { top: number; left: number };
  onSave: (note: string) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [note, setNote] = useState(head.note);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<boolean>) {
    setBusy(true);
    const ok = await action();
    setBusy(false);
    if (ok) onClose();
  }

  if (readOnly) {
    return (
      <div data-sprinkler-popup className="fixed z-[1500] bg-white border-[1.5px] border-rule rounded-lg shadow-lg p-3 w-64" style={style}>
        <div className="text-[10px] font-mono uppercase tracking-widest text-mist mb-2">Sprinkler head</div>
        <div className="text-sm text-ink whitespace-pre-wrap mb-2">{head.note || "No note."}</div>
        <button type="button" onClick={onClose} className="text-xs text-mist font-semibold hover:text-ink">
          Close
        </button>
      </div>
    );
  }

  return (
    <div data-sprinkler-popup className="fixed z-[1500] bg-white border-[1.5px] border-rule rounded-lg shadow-lg p-3 w-64" style={style}>
      <div className="text-[10px] font-mono uppercase tracking-widest text-mist mb-2">Sprinkler head</div>
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={3}
        placeholder="Notes: zone, nozzle, problem…"
        className="w-full text-sm border-[1.5px] border-rule rounded-lg p-2 mb-2 resize-none"
      />
      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={busy || note.trim() === head.note}
          onClick={() => run(() => onSave(note.trim()))}
          className="px-3 py-1.5 bg-green-mid text-white text-xs font-semibold rounded-lg hover:bg-green-dark transition-colors disabled:opacity-50"
        >
          Save
        </button>
        <button type="button" onClick={onClose} className="text-xs text-mist font-semibold hover:text-ink">
          Close
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => window.confirm("Delete this sprinkler head and its note?") && run(onDelete)}
          className="ml-auto text-xs text-mist font-semibold hover:text-red"
        >
          Delete
        </button>
      </div>
    </div>
  );
}
