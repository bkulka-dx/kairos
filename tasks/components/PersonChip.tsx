"use client";
// People chips: one look for a person everywhere. `inline` sits in a line of text (chat, descriptions, pickers);
// `card` is a grid tile (the People section of an inspected task or meeting, and benbot's show_people card).
// Chat markdown renders [Name](ref:person/<id>) as HTML, not React; App.tsx's `refAvatar` gives those chips the same avatar.
import { useState, type MouseEvent, type ReactNode } from "react";
import { CalendarCheck, Copy, Mail, Plus, Users, X } from "lucide-react";
import { copy, useContextMenu, type MenuItem } from "./interact";
import { askItems, ctxItem, useAsk } from "./ask";
import { useInspect } from "./inspect";
import { initials, type Person, type State } from "@/lib/model";

/** Profile photo, falling back to initials when there is none or it fails to load. */
export function Avatar({ p, size }: { p: Person; size?: number }) {
  const [broken, setBroken] = useState<string | null>(null);
  const style = size ? { width: size, height: size, fontSize: size * 0.4 } : undefined;
  if (p.avatar && broken !== p.avatar)
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="avatar avatar-img" src={p.avatar} alt="" style={style} referrerPolicy="no-referrer" onError={() => setBroken(p.avatar!)} />;
  return <span className="avatar" style={style}>{initials(p.name)}</span>;
}

type ChipProps = {
  p: Person; S?: State;
  variant?: "inline" | "card";
  /** Shown on the card's second line instead of role · company. */
  sub?: ReactNode;
  /** Small marker after the name, e.g. "On invite". */
  badge?: ReactNode;
  /** Adds a × (and a menu item) that removes them from whatever the chip is in. */
  onRemove?: () => void;
  removeLabel?: string;
};

export function PersonChip({ p, S, variant = "inline", sub, badge, onRemove, removeLabel = "Remove" }: ChipProps) {
  const inspect = useInspect();
  const menu = useContextMenu();
  const ask = useAsk();
  const acct = p.accountId ? S?.accounts.find((a) => a.id === p.accountId)?.name : undefined;
  const line = sub ?? ([p.role, p.company || acct].filter(Boolean).join(" · ") || p.email);
  const items: MenuItem[] = [
    { heading: [p.name, p.role].filter(Boolean).join(" · ") },
    { label: "Inspect", icon: <Users size={14} />, onSelect: () => inspect.person(p.id) },
    ...askItems(ask, ctxItem.person(p)),
    ...(p.email ? [
      { label: "Send email", icon: <Mail size={14} />, onSelect: () => { location.href = `mailto:${p.email}`; } },
      { label: "Copy email", icon: <Copy size={14} />, onSelect: () => copy(p.email!) },
    ] : []),
    { label: "Copy name", icon: <Copy size={14} />, onSelect: () => copy(p.name) },
    ...(onRemove ? ["sep" as const, { label: removeLabel, icon: <X size={14} />, danger: true, onSelect: onRemove }] : []),
  ];
  const onMenu = (e: MouseEvent) => menu(e, items);
  const tip = [p.name, p.role, p.company || acct, p.email].filter(Boolean).join(" · ");

  if (variant === "inline") {
    return (
      <span className="pchip" onContextMenu={onMenu}>
        <button type="button" className="pchip-main" onClick={() => inspect.person(p.id)} data-tip={tip}>
          <Avatar p={p} size={18} /><span className="pchip-name">{p.name}</span>
        </button>
        {onRemove && <button type="button" className="pchip-x" aria-label={`${removeLabel}: ${p.name}`} onClick={onRemove}><X size={11} /></button>}
      </span>
    );
  }
  return (
    <div className="pcard" onContextMenu={onMenu}>
      <button type="button" className="pcard-main" onClick={() => inspect.person(p.id)} data-tip={tip}>
        <Avatar p={p} size={30} />
        <span className="pcard-text">
          <span className="pcard-name">{p.name}{badge}</span>
          {line && <span className="pcard-sub">{line}</span>}
        </span>
      </button>
      {onRemove && <button type="button" className="pcard-x" aria-label={`${removeLabel}: ${p.name}`} data-tip={removeLabel} onClick={onRemove}><X size={12} /></button>}
    </div>
  );
}

/** "jane.doe@acme.com" → "Jane Doe". */
export const nameFromEmail = (email: string) =>
  email.split("@")[0].split(/[._+-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || email;

/** An invitee who isn't in People yet: dashed card with a one-click add. */
export function GuestChip({ email, onAdd }: { email: string; onAdd?: () => void }) {
  const name = nameFromEmail(email);
  return (
    <div className="pcard is-guest" data-tip={email}>
      <span className="pcard-main">
        <span className="avatar avatar-guest" style={{ width: 30, height: 30, fontSize: 12 }}>{initials(name)}</span>
        <span className="pcard-text">
          <span className="pcard-name">{name}</span>
          <span className="pcard-sub">{email}</span>
        </span>
      </span>
      {onAdd && <button type="button" className="pcard-add" onClick={onAdd} data-tip="Add to People"><Plus size={12} />Add</button>}
    </div>
  );
}

export const OnInvite = () => <span className="pcard-badge" data-tip="On the calendar invite"><CalendarCheck size={11} /></span>;

/** Grid of person cards (plus guests and an add control, when given). */
export function PeopleGrid({ children }: { children: ReactNode }) {
  return <div className="pgrid">{children}</div>;
}
