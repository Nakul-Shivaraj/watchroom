"use client";
// Quality picker: a small menu above the button (the browser's own dropdown can't be styled).
import { useEffect, useRef, useState } from "react";
import { CheckIcon } from "./icons.tsx";

type Props = {
  levels: number[];
  level: number;         // -1 = automatic
  playingLevel: number;
  onChange: (level: number) => void;
  onOpenChange: (open: boolean) => void;
};

export default function QualityMenu({ levels, level, playingLevel, onChange, onOpenChange }: Props) {
  const [open, setOpenState] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const setOpen = (v: boolean) => { setOpenState(v); onOpenChange(v); };

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", esc); };
  });

  if (levels.length < 2) return null;
  const shown = level >= 0 ? levels[level] : levels[playingLevel];

  const options = [{ value: -1, label: "Auto", hint: "Picks the best quality for your connection" },
    ...levels.map((h, i) => ({ value: i, label: `${h}p`, hint: "" })).reverse()];

  return (
    <div className="quality" ref={wrap}>
      <button type="button" className="quality-button" aria-haspopup="menu" aria-expanded={open}
        onClick={() => setOpen(!open)} aria-label="Video quality">
        {shown ? `${shown}p` : "Quality"}
        {level === -1 && <span className="quality-auto">Auto</span>}
      </button>
      {open && (
        <div className="quality-menu" role="menu" aria-label="Video quality">
          {options.map((o) => (
            <button key={o.value} type="button" role="menuitemradio" aria-checked={level === o.value}
              className="quality-item" onClick={() => { onChange(o.value); setOpen(false); }}>
              <span className="quality-check">{level === o.value && <CheckIcon />}</span>
              <span>
                {o.label}
                {o.value === -1 && playingLevel >= 0 && <span className="quality-now"> now {levels[playingLevel]}p</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
