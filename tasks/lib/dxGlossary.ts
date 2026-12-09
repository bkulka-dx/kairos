// DX glossary: short explanations of DX (getdx.com) concepts, shown as hover cards on the terms in saved analyses
// (lib/mentions.ts tags the first mention of each; components/HoverCards.tsx shows the card). Add terms here.
//
// Sourced from a scan of docs.getdx.com (Dec 2026): concepts/, dx-core-4/, benchmarks/, catalog/, scorecards/,
// snapshots/, dashboard/, self-service/, platformx/, data-studio/, ai-code-insights/, mcp/, dx-ai/, pulse/, studies/,
// playbooks/, team-hierarchies/, fabric/, organization/, personal-access-tokens/, the reports/ pages and the
// knowledgebase/ articles — every definition below traces to wording on one of those pages, not to general recall.
// Two things from the first draft of this file didn't hold up and were dropped: a claim that each DXI point is worth
// ~13 minutes/week (not stated anywhere in the docs), and a fixed list of ~15 named "drivers" (the driver set is
// configurable per customer from a DX question library; docs name only a handful as examples, folded into `driver`
// below instead of invented as separate terms). `staff-tools` and `org-token` describe internal Tasks-app usage
// (lib/dx.ts, lib/dx/staff.ts), not public DX docs.
//
// Haiku-learned terms (lib/autoGloss.ts) extend this list at runtime with ids like "auto:<slug>"; glossaryTerm() below
// resolves both.
import { autoGlossTerm } from "./autoGloss";

export type GlossaryTerm = {
  id: string;
  /** Tooltip heading. */
  title: string;
  /** One or two plain sentences. */
  def: string;
  /** Matched as whole words, case-insensitive; aliases written in capitals (DXI, CSAT) only match in capitals. */
  match: string[];
};

export const DX_GLOSSARY: GlossaryTerm[] = [
  // ---------- Measurement ----------
  { id: "dxi", title: "DXI · Developer Experience Index", match: ["DXI", "Developer Experience Index"],
    def: "A single score out of 100 for overall developer experience, calculated from driver responses in a snapshot. It's the baseline for tracking progress quarter over quarter and can be compared against industry benchmarks." },
  { id: "core4", title: "DX Core 4", match: ["Core 4", "DX Core 4"],
    def: "DX's framework for engineering productivity, combining ideas from DORA, SPACE and DevEx into four outcomes: Speed, Quality, Impact and Effectiveness (developers' experience, measured by the DXI). Each can be calculated from snapshot self-reports or, for Data Cloud customers, from connected systems." },
  { id: "benchmark", title: "Benchmarks (P50 / P75 / P90)", match: ["P50", "P75", "P90", "50th percentile", "75th percentile", "90th percentile", "industry benchmark", "industry benchmarks", "benchmark", "benchmarks"],
    def: "DX's percentile segments for comparing a score against other organizations: P50 is median performance, P75 is top-quartile (a good target for most orgs) and P90 is elite performance. A workspace can set its own default benchmark set and percentile." },
  { id: "snapshot", title: "Snapshot", match: ["snapshot", "snapshots"],
    def: "A recurring survey (5–10 minutes, usually quarterly) sent via Slack or Teams that asks developers, PMs or designers to rate drivers and workflows and leave comments. Combines scores with written feedback to find friction and track whether it improves." },
  { id: "participation", title: "Participation", match: ["participation", "participation rate", "response rate"],
    def: "The share of invited people who completed a snapshot. DX sends automatic reminders (nudges) to raise it; low participation makes results less reliable." },
  { id: "nudges", title: "Nudges", match: ["nudge", "nudges"],
    def: "Automatic reminders DX sends to people who haven't yet answered an open snapshot, to raise participation." },
  { id: "driver", title: "Driver", match: ["driver", "drivers", "driver score", "driver scores"],
    def: "A snapshot question topic that shapes developer experience — docs give examples like Code Maintainability, Local Iteration Speed, CI/CD, Documentation, collaboration, customer access and time to focus. Developers rate drivers and vote on what's slowing them down most; scores feed into the DXI. The exact set is configurable per organization from DX's question library, so it varies by customer." },
  { id: "workflow-q", title: "Workflow (snapshot question)", match: ["workflow question", "workflow questions"],
    def: "A snapshot question measuring a specific activity or friction point in time — e.g. time spent in meetings, waiting for code review, debugging CI, or share of work needing redoing. Compared against recommended targets and industry benchmarks." },
  { id: "csat", title: "CSAT", match: ["CSAT", "tool satisfaction"],
    def: "Simple 1–5 satisfaction scores for specific internal tools or platforms, asked in a snapshot, tracked over time." },
  { id: "attribute", title: "Attributes", match: ["attribute", "attributes", "attribute group", "attribute groups"],
    def: "Metadata on a user (Start Date, Seniority, Location, team, role…) used to filter and compare cohorts. DX-managed attributes are auto-populated from connected data (e.g. tenure, AI tool usage); self-reported ones come from snapshot answers; admin-set ones are uploaded from HR systems." },
  { id: "comments", title: "Snapshot comments", match: ["survey comments", "snapshot comments"],
    def: "Written feedback developers attach to a driver or CSAT question in a snapshot, for context behind the scores. Not anonymous to managers by design; managers can acknowledge a comment with a Like or reply to it directly." },
  { id: "triage", title: "Triage", match: ["triage"],
    def: "The process where a manager reviews their team's snapshot results and sets a status for each driver: Keep monitoring (acceptable), Make improvements (action needed) or Needs support (help needed from leadership or other teams)." },
  { id: "playbooks", title: "Playbooks", match: ["playbook", "playbooks"],
    def: "Research-backed guides for improving a specific driver, with concrete strategies and tactics. Workspace admins can customize which strategies and reading show for their org." },
  { id: "team-hierarchy", title: "Team hierarchy", match: ["team hierarchy", "team hierarchies"],
    def: "The org structure DX mirrors (teams rolling up to parent teams), uploaded or synced so reports can roll up correctly: managers see their team's results, directors see their whole org's." },
  { id: "system-metrics", title: "System metrics", match: ["system metrics", "system-based metrics"],
    def: "Quantitative data pulled from connected engineering tools (PR cycle time, deployment frequency, incident response time…), as opposed to what developers self-report in a snapshot. The two are meant to complement each other." },
  { id: "studies", title: "Studies", match: ["Studies"],
    def: "Targeted, one-off surveys to a specific audience, sent as a personal direct message from a person (not a bot) for a higher response rate — for validating a hypothesis or digging into one topic outside the regular snapshot cadence." },
  { id: "pulse", title: "Pulse", match: ["Pulse"],
    def: "Weekly alerts to engineering managers and leaders, generated from system-metric trends (velocity, quality, focus, individual activity) and delivered to Slack, Teams or Webex. Skipped for a week with nothing notable to report." },
  { id: "dx-ai", title: "DX AI", match: ["DX AI"],
    def: "DX's AI features across the product: survey summaries, TrueThroughput and Allocation scoring, the SQL-generating chat assistant, activity recaps, and AI Code Insights' session evaluation. Runs on Anthropic and OpenAI models via AWS Bedrock; DX scrubs recognized secrets and personal data before sending customer content to a provider." },

  // ---------- Core 4 metrics ----------
  { id: "dora", title: "DORA metrics", match: ["DORA"],
    def: "Four standard delivery metrics, self-reportable or system-calculated: Lead time for changes (commit to production), Deploy frequency, Change fail percentage (changes that cause an incident or outage) and Failed deployment recovery time (time to restore service)." },
  { id: "pr-throughput", title: "PR throughput", match: ["PR throughput", "PRs per engineer", "TrueThroughput"],
    def: "Merged pull requests divided by contributing engineers over a period; bot PRs are excluded. TrueThroughput is DX's AI-weighted variant that adjusts for a PR's complexity, like a weighted GPA, for a truer output measure." },
  { id: "allocation", title: "Allocation", match: ["Allocation report"],
    def: "How engineering effort splits across Features, Maintenance, Fixes and Other, either self-reported in a snapshot (New capabilities vs. KTLO and maintenance) or system-based from AI classification of merged PRs." },
  { id: "ktlo", title: "KTLO · Keep the lights on", match: ["KTLO"],
    def: "Work that keeps existing systems running — maintenance, fixes, operational toil — as opposed to new capabilities. One side of DX's self-reported Allocation / time-split question." },
  { id: "capex", title: "CapEx reporting", match: ["CapEx"],
    def: "DX's reporting for GAAP software capitalization: categorizing developer time (in Dev Weeks) as capitalized vs. expensed work, typically from a Jira/Linear custom field, for finance's books." },

  // ---------- Catalog, scorecards, self-service (Fabric) ----------
  { id: "fabric", title: "DX Fabric", match: ["DX Fabric", "Fabric"],
    def: "The product tier bundling Software catalog, Scorecards and Self-service — architectural context, standards tracking, and the automation layer to act on both. Availability depends on which features are enabled for the account." },
  { id: "catalog", title: "Software catalog", match: ["software catalog", "catalog"],
    def: "A live inventory of an org's software (services, teams, APIs, infra…) as entities with ownership, relations and properties, built from connected systems. Fabric only." },
  { id: "entity", title: "Entity", match: ["entity", "entities", "catalog entity", "catalog entities", "entity type", "entity types"],
    def: "One item in the Software catalog (a Service, Team, or a custom type), with a type, properties, one or more owners, and aliases linking it to the same thing in other tools (PagerDuty, GitHub, Jira…)." },
  { id: "scorecard", title: "Scorecard", match: ["scorecard", "scorecards"],
    def: "A set of SQL-written checks run against catalog entities to track a standard (production readiness, service maturity, DORA metrics…). Level-based scorecards group checks into tiers (Bronze/Silver/Gold); points-based ones sum points per passing check. Checks re-evaluate every two hours." },
  { id: "check", title: "Scorecard check", match: ["scorecard check", "scorecard checks", "failing check", "failing checks"],
    def: "One SQL rule in a scorecard that an entity passes or fails. Failing checks keep an entity out of the next level (or cost it points)." },
  { id: "initiatives", title: "Initiatives (scorecards)", match: ["initiative", "initiatives"],
    def: "Trackable tasks created directly from failing scorecard checks, to drive and report on progress toward a standard — migrations, security fixes, compliance deadlines. Fabric only." },

  // ---------- Data and automation ----------
  { id: "data-studio", title: "Data Studio", match: ["Data Studio"],
    def: "DX's PostgreSQL query and visualization tool over its engineering data, for custom reports and dashboards. Includes an AI assistant that generates SQL and charts from a plain-language request." },
  { id: "self-service", title: "Self-service workflows", match: ["self-service workflow", "self-service workflows"],
    def: "Automations (global or scoped to a catalog entity) that run an HTTP request to provision resources, change settings, or respond to an incident — triggered by a person or by a scorecard check. Fabric only." },
  { id: "mcp-server", title: "DX MCP server", match: ["DX MCP", "MCP server"],
    def: "DX's read-only Model Context Protocol server, letting an MCP-compatible AI client query DX data (catalog, snapshots, scorecard checks) directly. Authenticated with an organization token or personal access token; write operations go through the DX CLI instead." },

  // ---------- AI Code Insights ----------
  { id: "ai-code-insights", title: "AI Code Insights", match: ["AI Code Insights"],
    def: "Attributes AI-written code and coding-agent sessions (Claude Code, Cursor, Copilot and others, via a local daemon and agent hooks), so teams can see how much committed code is AI-generated, how AI-heavy PRs move through review, and where agents get stuck." },
  { id: "agent-experience-score", title: "Agent Experience Score", match: ["Agent Experience Score"],
    def: "Rates the quality of context a coding agent got in a session, on DX's CAFE(S) framework: Clarity, Actionability, Fidelity and Efficiency (each 1–5; Security is tracked but excluded from the score), averaged. It scores the context given, not the agent's output quality or the task's difficulty." },
  { id: "ai-code-percentage", title: "AI code percentage", match: ["AI code percentage"],
    def: "The share of committed code attributed to a supported coding agent. 0% means attribution was available and measured AI-written changes were zero; a dash means no attribution signal was available for that commit at all — not proof the code was hand-written." },
  { id: "ai-cost-management", title: "AI cost management", match: ["AI cost management"],
    def: "Tracks AI coding-tool spend, token/credit usage and output (merged PRs, cost per PR) across teams and tools, from connected AI tool data and, optionally, AI Code Insights sessions." },
  { id: "ai-dollar-impact", title: "AI Dollar Impact", match: ["AI Dollar Impact"],
    def: "An AI Code Insights report estimating the dollar value of AI agent usage." },

  // ---------- Internal (DX staff / Tasks app) ----------
  { id: "staff-tools", title: "Staff Tools", match: ["Staff Tools"],
    def: "DX's internal admin interface for DX staff to view and support customer accounts. Internal only, never seen by customers. In Tasks, an account's Staff Tools id or link lets the app read its DX data even without an org token." },
  { id: "org-token", title: "Organization token", match: ["org token", "org tokens", "organization token", "organization tokens"],
    def: "A token created in a customer's own DX instance (Admin → Organization tokens) for machine-to-machine access, not tied to one user. The alternative is a personal access token: user-scoped, audit-attributed to the person who created it, and limited to their role's permissions." },
];

export const glossaryTerm = (id: string) => DX_GLOSSARY.find((t) => t.id === id) ?? autoGlossTerm(id);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
/** Text inside these is never tagged. */
const SKIP = new Set(["a", "code", "pre", "abbr", "script", "style", "button", "kbd"]);

type Alias = { text: string; caps: boolean; term: GlossaryTerm };
function compile(terms: GlossaryTerm[]) {
  // Longest first, so "driver scores" wins over "driver" and "DX Core 4" over "Core 4".
  const aliases: Alias[] = terms.flatMap((term) => term.match.map((text) => ({ text, caps: /[A-Z]{2}/.test(text) && text === text.toUpperCase(), term })))
    .sort((a, b) => b.text.length - a.text.length);
  const byLower = new Map<string, Alias[]>();
  for (const a of aliases) { const k = a.text.toLowerCase(); byLower.set(k, [...(byLower.get(k) ?? []), a]); }
  const re = new RegExp(`(?<![\\w-])(?:${aliases.map((a) => reEsc(a.text)).join("|")})(?![\\w-])`, "gi");
  return { re, find: (m: string) => byLower.get(m.toLowerCase().replace(/\s+/g, " "))?.find((a) => !a.caps || m === a.text) };
}
let compiled: ReturnType<typeof compile> | null = null;

/**
 * Wrap the first mention of each glossary term in `html` (already sanitized) in a `.gloss-term` span with a tooltip
 * (`data-tip-title` + `data-tip`, shown by components/interact.tsx). Text in links, code and buttons is left alone.
 */
export function glossarize(html: string, terms: GlossaryTerm[] = DX_GLOSSARY): string {
  if (!html) return html;
  const { re, find } = terms === DX_GLOSSARY ? (compiled ??= compile(terms)) : compile(terms);
  const done = new Set<string>();
  const stack: string[] = [];
  let skipping = 0;
  return html.split(/(<[^>]*>)/).map((part) => {
    if (part.startsWith("<")) {
      const m = part.match(/^<(\/?)([a-zA-Z][\w-]*)/);
      if (m && !/\/>$/.test(part)) {
        const tag = m[2].toLowerCase();
        if (!m[1]) { stack.push(tag); if (SKIP.has(tag)) skipping++; }
        else {
          const i = stack.lastIndexOf(tag);
          if (i >= 0) { for (const t of stack.splice(i)) if (SKIP.has(t)) skipping--; }
        }
      }
      return part;
    }
    if (skipping || !part.trim()) return part;
    return part.replace(re, (m) => {
      const a = find(m);
      if (!a || done.has(a.term.id)) return m;
      done.add(a.term.id);
      return `<span class="gloss-term" tabindex="0" data-tip-title="${esc(a.term.title)}" data-tip="${esc(a.term.def)}" data-tip-fast="">${m}</span>`;
    });
  }).join("");
}
