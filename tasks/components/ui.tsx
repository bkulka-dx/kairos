"use client";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check } from "lucide-react";

export function Checkbox({ done, pri, onToggle, size = 18 }: { done: boolean; pri: number; onToggle: () => void; size?: number }) {
  return (
    <button type="button" className={`check pri-${pri} ${done ? "is-done" : ""}`} style={{ width: size, height: size }}
      aria-label={done ? "Mark incomplete" : "Complete task"} aria-pressed={done}
      onClick={(e) => { e.stopPropagation(); onToggle(); }}>
      <Check size={size - 6} strokeWidth={3} />
    </button>
  );
}

export function IconButton({ label, onClick, children, className = "" }: { label: string; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button type="button" className={`icon-btn ${className}`} data-tip={label} aria-label={label}
      onClick={(e) => { e.stopPropagation(); onClick(); }}>
      {children}
    </button>
  );
}

export function Menu({ icon, label, active, align = "right", up, children }: {
  icon: ReactNode; label: string; active?: boolean; align?: "left" | "right"; up?: boolean; children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button type="button" className={`tbtn ${active ? "is-active" : ""}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        {icon}<span>{label}</span>
      </button>
      {open && <div className={`menu-panel align-${align} ${up ? "up" : ""}`}>{children}</div>}
    </div>
  );
}

export function MenuOption({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className={`menu-opt ${selected ? "is-selected" : ""}`} onClick={onClick}>
      <span className="menu-opt-label">{children}</span>
      {selected && <Check size={14} />}
    </button>
  );
}

export const Dot = ({ color }: { color?: string }) => (
  <span className="dot" style={{ background: color || "var(--fg-3)", "--dc": color || "var(--fg-3)" } as CSSProperties} />
);

/** Small gradient icon tile tinted by `color`. */
export const Tile = ({ color, size = 24, children }: { color: string; size?: number; children: ReactNode }) => (
  <span className="tile" style={{ "--tc": color, width: size, height: size } as CSSProperties}>{children}</span>
);
