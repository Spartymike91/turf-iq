import Link from "next/link";
import { AGREEMENT_WORDING } from "@/lib/legal";

const LINKS: Record<string, string> = { "Terms of Service": "/terms", "Privacy Policy": "/privacy" };

export default function AgreeCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 text-xs text-mist">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} required className="mt-0.5" />
      <span>
        {AGREEMENT_WORDING.split(/(Terms of Service|Privacy Policy)/).map((part) =>
          LINKS[part] ? (
            <Link key={part} href={LINKS[part]} target="_blank" className="text-green-mid font-semibold hover:underline">
              {part}
            </Link>
          ) : (
            part
          )
        )}
      </span>
    </label>
  );
}
