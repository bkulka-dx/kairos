"use client";
import type { ReactNode } from "react";
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Flag, ListFilter, Rows3, Search, X } from "lucide-react";
import { Menu, MenuOption } from "./ui";
import type { Display, DueFilter, GroupKey, SortKey } from "@/lib/model";

const SORTS: [SortKey, string][] = [["next", "Do order"], ["due", "Due date"], ["pri", "Priority"], ["title", "Name"], ["created", "Date added"]];
const GROUPS: [GroupKey, string][] = [["none", "None"], ["project", "Project › Initiative"], ["account", "Account"], ["due", "Due date"], ["pri", "Priority"]];
const DUES: [DueFilter, string][] = [["any", "Any time"], ["overdue", "Overdue"], ["today", "Due today"], ["week", "Next 7 days"], ["nodate", "No date"]];

export default function Toolbar({ d, set, q, setQ, inProject, reset, tags, calendar, children }: {
  d: Display; set: (p: Partial<Display>) => void; q: string; setQ: (s: string) => void; inProject: boolean; reset: () => void; tags: string[];
  /** Calendar layout: sort and group don't apply, so hide them. */ calendar?: boolean; children?: ReactNode;
}) {
  const nFilters = (d.pri.length ? 1 : 0) + (d.due !== "any" ? 1 : 0) + (d.showDone ? 1 : 0) + (d.tags?.length ? 1 : 0);
  const dt = d.tags ?? [];
  const groupLabel = d.group === "project" && inProject ? "Initiative" : GROUPS.find((g) => g[0] === d.group)![1];

  return (
    <div className="toolbar">
      <label className="search">
        <Search size={15} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tasks" aria-label="Search tasks" />
        {q && <button type="button" aria-label="Clear search" onClick={() => setQ("")}><X size={14} /></button>}
      </label>

      <Menu icon={<ListFilter size={15} />} label={nFilters ? `Filter · ${nFilters}` : "Filter"} active={nFilters > 0}>
        <div className="menu-label">Priority</div>
        <div className="chips">
          {[1, 2, 3, 4].map((p) => (
            <button key={p} type="button" className={`chip pri-${p} ${d.pri.includes(p) ? "is-on" : ""}`}
              onClick={() => set({ pri: d.pri.includes(p) ? d.pri.filter((x) => x !== p) : [...d.pri, p] })}>
              <Flag size={12} fill={p < 4 ? "currentColor" : "none"} />P{p}
            </button>
          ))}
        </div>
        {tags.length > 0 && <>
          <div className="menu-label">Tags</div>
          <div className="chips chips-wrap">
            {tags.map((g) => (
              <button key={g} type="button" className={`chip tag-chip ${dt.includes(g) ? "is-on" : ""}`}
                onClick={() => set({ tags: dt.includes(g) ? dt.filter((x) => x !== g) : [...dt, g] })}>#{g}</button>
            ))}
          </div>
        </>}
        <div className="menu-label">Due</div>
        {DUES.map(([k, l]) => <MenuOption key={k} selected={d.due === k} onClick={() => set({ due: k })}>{l}</MenuOption>)}
        <div className="menu-sep" />
        <label className="switch-row">
          <span>Show completed</span>
          <input type="checkbox" className="switch" checked={d.showDone} onChange={(e) => set({ showDone: e.target.checked })} />
        </label>
        {nFilters > 0 && <button type="button" className="menu-reset" onClick={() => set({ pri: [], due: "any", showDone: false, tags: [] })}>Clear filters</button>}
      </Menu>

      {!calendar && <>
      <Menu icon={d.dir === "asc" ? <ArrowUpNarrowWide size={15} /> : <ArrowDownWideNarrow size={15} />} label={SORTS.find((s) => s[0] === d.sort)![1]}>
        <div className="menu-label">Sort by</div>
        {SORTS.map(([k, l]) => <MenuOption key={k} selected={d.sort === k} onClick={() => set({ sort: k })}>{l}</MenuOption>)}
        <div className="menu-sep" />
        <div className="seg seg-full">
          <button type="button" className={d.dir === "asc" ? "is-on" : ""} onClick={() => set({ dir: "asc" })}><ArrowUpNarrowWide size={13} />Ascending</button>
          <button type="button" className={d.dir === "desc" ? "is-on" : ""} onClick={() => set({ dir: "desc" })}><ArrowDownWideNarrow size={13} />Descending</button>
        </div>
      </Menu>

      <Menu icon={<Rows3 size={15} />} label={d.group === "none" ? "Group" : `Group: ${groupLabel}`} active={d.group !== "none"}>
        <div className="menu-label">Group by</div>
        {GROUPS.map(([k, l]) => (
          <MenuOption key={k} selected={d.group === k} onClick={() => set({ group: k })}>{k === "project" && inProject ? "Initiative" : l}</MenuOption>
        ))}
        <div className="menu-sep" />
        <button type="button" className="menu-reset" onClick={reset}>Reset view to default</button>
      </Menu>
      </>}
      {children}
    </div>
  );
}
