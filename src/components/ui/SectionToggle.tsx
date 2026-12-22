"use client";

// Section title that folds a long card open and closed with a +/− box,
// with a short count beside it so a folded section still says what's inside.
export default function SectionToggle({
  title,
  count,
  open,
  onToggle,
  small = false,
}: {
  title: string;
  count: string;
  open: boolean;
  onToggle: () => void;
  small?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="flex items-center gap-2.5 text-left group"
    >
      <span
        aria-hidden="true"
        className="w-6 h-6 flex items-center justify-center rounded-md border-[1.5px] border-rule text-green-dark font-mono text-sm leading-none group-hover:border-green-mid"
      >
        {open ? "\u2212" : "+"}
      </span>
      <span className={`font-serif text-green-dark ${small ? "text-base" : "text-lg"}`}>{title}</span>
      <span className="text-xs text-mist">
        {count}
        {open ? "" : " \u00b7 click to show"}
      </span>
    </button>
  );
}
