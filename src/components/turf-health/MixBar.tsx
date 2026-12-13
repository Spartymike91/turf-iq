"use client";

import { useCallback, useEffect, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import type { MixLine, SavedMix } from "@/lib/mixes";

interface Props {
  courseId: string;
  selectedId: string;
  // The lines as they stand in the form, ready to be saved.
  currentLines: () => MixLine[];
  areaSqft: string;
  onPick: (mix: SavedMix | null) => void;
  onSelect: (id: string) => void;
}

const buttonClass =
  "px-2.5 py-1.5 border-[1.5px] border-rule rounded-lg text-xs font-semibold hover:border-green-mid bg-white transition-colors";

function money(amount: number) {
  return amount.toLocaleString("en-US", { style: "currency", currency: "USD" });
}

// Pick, save, update and delete mixes, and show how often the picked one has
// gone out this year.
export default function MixBar({ courseId, selectedId, currentLines, areaSqft, onPick, onSelect }: Props) {
  const [mixes, setMixes] = useState<SavedMix[]>([]);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [history, setHistory] = useState<{ mixId: string; applications: number; cost: number } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const { data } = await createClient()
      .from("application_mixes")
      .select("id, name, area_sqft, lines")
      .eq("course_id", courseId)
      .order("name");
    setMixes((data ?? []) as SavedMix[]);
  }, [courseId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is set after the fetch resolves
    load();
  }, [load]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    async function loadHistory() {
      const supabase = createClient();
      const yearStart = `${new Date().getFullYear()}-01-01`;
      const [fert, pest] = await Promise.all([
        supabase
          .from("fertilizer_applications")
          .select("application_date, zone, cost")
          .eq("mix_id", selectedId)
          .gte("application_date", yearStart),
        supabase.from("pest_applications").select("applied_at, area, cost").eq("mix_id", selectedId).gte("applied_at", yearStart),
      ]);
      if (cancelled) return;
      // One application = one date and area, however many products were in it.
      const applications = new Set([
        ...(fert.data ?? []).map((r) => `${r.application_date}|${r.zone}`),
        ...(pest.data ?? []).map((r) => `${String(r.applied_at).slice(0, 10)}|${r.area}`),
      ]).size;
      const cost = [...(fert.data ?? []), ...(pest.data ?? [])].reduce((sum, r) => sum + Number(r.cost ?? 0), 0);
      setHistory({ mixId: selectedId, applications, cost });
    }
    loadHistory();
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  const selected = mixes.find((m) => m.id === selectedId);
  const shownHistory = history && history.mixId === selectedId ? history : null;

  async function save(mixName: string, id?: string) {
    const lines = currentLines();
    if (!mixName.trim() || lines.length === 0) {
      setMessage("Add at least one product and a name first.");
      return;
    }
    setSaving(true);
    setMessage(null);
    const row = { course_id: courseId, name: mixName.trim(), area_sqft: areaSqft ? Number(areaSqft) : null, lines };
    const supabase = createClient();
    const { data, error } = id
      ? await supabase.from("application_mixes").update(row).eq("id", id).select("id").single()
      : await supabase.from("application_mixes").insert(row).select("id").single();
    if (error) {
      setMessage(
        error.code === "23505"
          ? "A mix with that name already exists."
          : error.message.includes("row-level security policy")
            ? "Only an owner or superintendent can save mixes."
            : error.message
      );
    } else {
      await load();
      onSelect(data.id);
      setNaming(false);
      setName("");
      setMessage(`Saved "${row.name}" with ${lines.length} product${lines.length === 1 ? "" : "s"}.`);
    }
    setSaving(false);
  }

  async function remove(mix: SavedMix) {
    if (!window.confirm(`Delete the saved mix "${mix.name}"? Applications already logged are kept.`)) return;
    const { data, error } = await createClient().from("application_mixes").delete().eq("id", mix.id).select("id");
    if (error || !data?.length) {
      setMessage("Only an owner or superintendent can delete mixes.");
      return;
    }
    onPick(null);
    setMessage(null);
    await load();
  }

  return (
    <div className="flex flex-col gap-1.5 pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-[11px] font-semibold uppercase tracking-wide">Custom mix</label>
        <select
          value={selectedId}
          onChange={(e) => {
            setMessage(null);
            onPick(mixes.find((m) => m.id === e.target.value) ?? null);
          }}
          className="min-w-[180px] px-2 py-1.5 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
        >
          <option value="">{mixes.length ? "Choose a mix…" : "None saved yet"}</option>
          {mixes.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} ({m.lines.length})
            </option>
          ))}
        </select>
        {naming ? (
          <>
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                // Enter saves the mix, not the whole application form.
                if (e.key === "Enter") {
                  e.preventDefault();
                  save(name);
                }
              }}
              placeholder="Mix name, e.g. Week 1"
              className="px-2 py-1.5 border-[1.5px] border-rule rounded-lg text-sm outline-none focus:border-green-mid"
            />
            <button type="button" disabled={saving} onClick={() => save(name)} className={buttonClass}>
              Save mix
            </button>
            <button type="button" onClick={() => setNaming(false)} className="text-mist text-xs font-semibold">
              Cancel
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setNaming(true)} className={buttonClass}>
            Save as new mix
          </button>
        )}
        {selected && !naming && (
          <>
            <button type="button" disabled={saving} onClick={() => save(selected.name, selected.id)} className={buttonClass}>
              Update “{selected.name}”
            </button>
            <button type="button" onClick={() => remove(selected)} className="text-mist text-xs font-semibold hover:text-red">
              Delete mix
            </button>
          </>
        )}
      </div>
      {shownHistory && (
        <div className="text-[11px] text-mist">
          This year: {shownHistory.applications} application{shownHistory.applications === 1 ? "" : "s"}, {money(shownHistory.cost)}
        </div>
      )}
      {message && <div className="text-[11px] text-green-dark">{message}</div>}
    </div>
  );
}
