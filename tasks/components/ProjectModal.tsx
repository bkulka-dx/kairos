"use client";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import {
  BookOpen, Briefcase, ChartColumn, Check, Code, Flag, FolderClosed, Heart, Lightbulb, Megaphone, Rocket, Shield, Star, Target,
  Trash2, Users, Wrench, X, Zap, type LucideIcon,
} from "lucide-react";
import { Dot, Tile } from "./ui";
import { COLORS, PROJECT_ICONS, allTags, normTag, type Project, type ProjectIcon, type State } from "@/lib/model";

export const ICONS: Record<ProjectIcon, LucideIcon> = {
  folder: FolderClosed, target: Target, rocket: Rocket, briefcase: Briefcase, star: Star, flag: Flag, book: BookOpen, code: Code,
  chart: ChartColumn, users: Users, megaphone: Megaphone, lightbulb: Lightbulb, wrench: Wrench, shield: Shield, heart: Heart, zap: Zap,
};

/** The editable fields of a project (everything except id and initiatives). */
export type ProjectFields = Pick<Project, "name" | "color" | "desc" | "icon" | "accountId" | "tags">;

/** Create (no `project`) or edit a project. Delete is offered when editing; it only unassigns the project's tasks. */
export default function ProjectModal({ S, project, save, remove, close }: {
  S: State; project?: Project; save: (f: ProjectFields) => void; remove?: () => void; close: () => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [desc, setDesc] = useState(project?.desc ?? "");
  const [color, setColor] = useState(project?.color ?? COLORS[S.projects.length % COLORS.length]);
  const [icon, setIcon] = useState<ProjectIcon | undefined>(project?.icon);
  const [accountId, setAccountId] = useState(project?.accountId ?? "");
  const [tags, setTags] = useState((project?.tags ?? []).join(", "));
  const [confirming, setConfirming] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [close]);

  const trimmed = name.trim();
  const taken = S.projects.some((p) => p.id !== project?.id && p.name.trim().toLowerCase() === trimmed.toLowerCase());
  const taskCount = project ? S.tasks.filter((t) => t.projId === project.id).length : 0;
  const custom = !COLORS.includes(color);
  const Icon = icon ? ICONS[icon] : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed || taken) return;
    const tagList = [...new Set(tags.split(/[,\s]+/).map(normTag).filter(Boolean))];
    save({
      name: trimmed, color, desc: desc.trim() || undefined, icon,
      accountId: accountId || null, tags: tagList.length ? tagList : undefined,
    });
  };

  return (
    <div className="dx-modal" role="dialog" aria-modal="true" aria-label={project ? "Edit project" : "New project"}>
      <div className="dx-scrim" onClick={close} />
      <form className="dx-modal-card proj-modal" onSubmit={submit} style={{ "--pc": color } as CSSProperties}>
        <div className="dx-head">
          <h3>
            {Icon ? <Tile color={color} size={22}><Icon size={13} strokeWidth={2.25} /></Tile> : <Dot color={color} />}
            {project ? "Edit project" : "New project"}
          </h3>
          <span className="dx-actions"><button type="button" className="icon-btn" onClick={close} aria-label="Close"><X size={16} /></button></span>
        </div>

        <div className="acct-fields">
          <label htmlFor="proj-name">Name</label>
          <div>
            <input id="proj-name" ref={nameRef} className="text-input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Project name" maxLength={80} />
            {taken && <small className="danger">A project with that name already exists.</small>}
          </div>

          <label htmlFor="proj-desc">Description</label>
          <textarea id="proj-desc" className="text-input proj-desc" value={desc} onChange={(e) => setDesc(e.target.value)} rows={2}
            placeholder="What is this project about? (optional)" maxLength={300} />

          <label>Color</label>
          <div className="proj-swatches" role="radiogroup" aria-label="Color">
            {COLORS.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={color === c} aria-label={c} className={`proj-swatch ${color === c ? "is-on" : ""}`}
                style={{ background: c }} onClick={() => setColor(c)}>{color === c && <Check size={12} strokeWidth={3} />}</button>
            ))}
            <label className={`proj-swatch proj-custom ${custom ? "is-on" : ""}`} title="Custom color" style={custom ? { background: color } : undefined}>
              {custom ? <Check size={12} strokeWidth={3} /> : "+"}
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Custom color" />
            </label>
          </div>

          <label>Icon</label>
          <div className="proj-icons" role="radiogroup" aria-label="Icon">
            <button type="button" role="radio" aria-checked={!icon} className={`proj-icon ${!icon ? "is-on" : ""}`} onClick={() => setIcon(undefined)} title="No icon (color dot)">
              <Dot color={color} />
            </button>
            {PROJECT_ICONS.map((k) => {
              const I = ICONS[k];
              return (
                <button key={k} type="button" role="radio" aria-checked={icon === k} aria-label={k} title={k}
                  className={`proj-icon ${icon === k ? "is-on" : ""}`} onClick={() => setIcon(k)}><I size={15} /></button>
              );
            })}
          </div>

          <label htmlFor="proj-acct">Account</label>
          <div className="field-inline">
            <select id="proj-acct" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">— none —</option>
              {S.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <small className="muted">New tasks here get this account</small>
          </div>

          <label htmlFor="proj-tags">Tags</label>
          <div>
            <input id="proj-tags" className="text-input" list="proj-tag-list" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. renewal, q1" />
            <datalist id="proj-tag-list">{allTags(S).map((g) => <option key={g} value={g} />)}</datalist>
            <small className="muted">Added to new tasks in this project</small>
          </div>
        </div>

        <div className="proj-foot">
          {project && remove && (confirming
            ? <span className="proj-confirm">
                <span className="danger">Delete “{project.name}”{project.initiatives.length ? ` and ${project.initiatives.length} initiative${project.initiatives.length > 1 ? "s" : ""}` : ""}?
                  {taskCount ? ` ${taskCount} task${taskCount > 1 ? "s" : ""} will be unassigned, not deleted.` : ""}</span>
                <button type="button" className="tbtn danger-solid" onClick={remove}>Delete</button>
                <button type="button" className="tbtn" onClick={() => setConfirming(false)}>Keep</button>
              </span>
            : <button type="button" className="tbtn danger" onClick={() => setConfirming(true)}><Trash2 size={14} />Delete project</button>)}
          <span className="proj-foot-end">
            <button type="button" className="tbtn" onClick={close}>Cancel</button>
            <button type="submit" className="btn-primary" disabled={!trimmed || taken}>{project ? "Save" : "Create project"}</button>
          </span>
        </div>
      </form>
    </div>
  );
}
