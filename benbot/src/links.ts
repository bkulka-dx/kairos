// Smart links: what a URL points at (service, icon, a short readable name), from the URL alone. No network, no framework,
// so the chat, the cards and a host app's own editor can all render links the same way. Titles fetched elsewhere
// (a host's title service) replace the derived label for bare links.
//
// App item links use the `ref:` scheme: [Onboarding](ref:project/abc123). The host decides what opening one does.

export type LinkIcon =
  | "message" | "ticket" | "page" | "board" | "doc" | "sheet" | "slides" | "form" | "folder" | "file" | "calendar"
  | "video" | "code" | "design" | "person" | "link"
  // app items (ref: links)
  | "task" | "project" | "initiative" | "account";

export type SmartLink = {
  url: string;
  /** Stable key for styling, e.g. "slack", "jira", "gdoc", "web", "ref". */
  service: string;
  /** Human name of the service, e.g. "Slack", "Jira". */
  serviceName: string;
  icon: LinkIcon;
  /** What to show: the link's own text when it has some, else a name derived from the URL. */
  label: string;
  /** True when the link has no text of its own (a pasted URL), so a fetched title would help. */
  bare: boolean;
  /** For ref: links. */
  ref?: { type: string; id: string };
  /** Favicon key for the host's favicon service: a known service id ("slack", "gdoc"…) or "host:<hostname>". */
  favicon?: string;
};

/** Services with a favicon of their own (keys a host's favicon service should know); others use "host:<hostname>". */
export const FAVICON_SERVICES = [
  "slack", "gmail", "gdrive", "gdoc", "gsheet", "gslides", "gform", "gcal", "meet", "jira", "confluence", "atlassian", "trello",
  "figma", "datadog", "loom", "zoom", "github", "gitlab", "notion", "linear", "salesforce", "hubspot", "youtube",
] as const;

/** claude.ai connector (MCP server) name → service, for tool chips. Matched against the part after "claude_ai_". */
const CONNECTORS: [RegExp, string, string, LinkIcon][] = [
  [/^Slack$/i, "slack", "Slack", "message"],
  [/^Gmail$/i, "gmail", "Gmail", "message"],
  [/^Google_Drive$/i, "gdrive", "Drive", "folder"],
  [/^Google_Docs$/i, "gdoc", "Docs", "doc"],
  [/^Google_Sheets$/i, "gsheet", "Sheets", "sheet"],
  [/^Google_Slides$/i, "gslides", "Slides", "slides"],
  [/^Google_Calendar$/i, "gcal", "Calendar", "calendar"],
  [/^Atlassian/i, "atlassian", "Atlassian", "ticket"],
  [/^Trello$/i, "trello", "Trello", "board"],
  [/^Figma$/i, "figma", "Figma", "design"],
  [/^Datadog$/i, "datadog", "Datadog", "link"],
  [/^Notion$/i, "notion", "Notion", "page"],
  [/^Linear$/i, "linear", "Linear", "ticket"],
  [/^GitHub$/i, "github", "GitHub", "code"],
];

export type ToolService = { service: string; serviceName: string; icon: LinkIcon; favicon: string };

/**
 * The service behind a tool name, for action chips: claude.ai connector tools ("mcp__claude_ai_Slack__slack_read_file"),
 * Atlassian's Jira/Confluence tools by their name. Null for everything else (the host labels its own tools).
 */
export function toolService(tool: string): ToolService | null {
  const m = /^mcp__claude_ai_(.+?)__(.+)$/.exec(tool);
  if (!m) return null;
  const hit = CONNECTORS.find(([re]) => re.test(m[1]));
  if (!hit) return { service: "web", serviceName: m[1].replace(/_/g, " "), icon: "link", favicon: "" };
  let [, service, serviceName, icon] = hit;
  if (service === "atlassian") {
    if (/jira|jql|issue|transition/i.test(m[2])) { service = "jira"; serviceName = "Jira"; }
    else if (/confluence|page|space/i.test(m[2])) { service = "confluence"; serviceName = "Confluence"; icon = "page"; }
  }
  return { service, serviceName, icon, favicon: service };
}

/** Where fetched titles come from (the host app provides one; benbot only reads it). */
export type LinkTitleSource = {
  /** Known title for a URL: a string, null if there's none to find, undefined if not looked up yet. */
  get(url: string): string | null | undefined;
  /** Ask for titles (the source batches and caches); subscribers are told when any arrive. */
  request(urls: string[]): void;
  subscribe(fn: () => void): () => void;
};

const REF_ICONS: Record<string, LinkIcon> = { task: "task", project: "project", initiative: "initiative", account: "account", person: "person", ticket: "ticket" };

/** `ref:task/abc` → { type: "task", id: "abc" }. */
export function parseRef(href: string | undefined | null): { type: string; id: string } | null {
  const m = /^ref:([a-z][a-z_-]{0,30})\/([A-Za-z0-9_.:-]{1,120})$/.exec((href ?? "").trim());
  return m ? { type: m[1], id: m[2] } : null;
}

/** Turn "Q4-Planning-Doc" / "q4_planning+doc" into "Q4 Planning Doc". */
const words = (s: string) => {
  let t = s;
  try { t = decodeURIComponent(s.replace(/\+/g, " ")); } catch {}
  return t.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const looksLikeUrl = (s: string) => /^(https?:\/\/|www\.)\S+$/i.test(s.trim());

type Derived = { service: string; serviceName: string; icon: LinkIcon; label: string };

function derive(u: URL): Derived {
  const h = u.hostname.replace(/^www\./, "").toLowerCase();
  const p = u.pathname.split("/").filter(Boolean);
  const S = (service: string, serviceName: string, icon: LinkIcon, label: string): Derived => ({ service, serviceName, icon, label });

  if (h === "slack.com" || h.endsWith(".slack.com")) {
    if (p[0] === "archives" && p[2]?.startsWith("p")) return S("slack", "Slack", "message", u.searchParams.get("thread_ts") ? "Slack thread" : "Slack message");
    if (p[0] === "archives" && p[1]) return S("slack", "Slack", "message", "Slack channel");
    if (p[0] === "docs" || p[0] === "canvas") return S("slack", "Slack", "doc", "Slack canvas");
    if (p[0] === "files" && p[3]) return S("slack", "Slack", "file", words(p[3]));
    if (p[0] === "lists") return S("slack", "Slack", "sheet", "Slack list");
    if (p[0] === "team" && p[1]) return S("slack", "Slack", "person", "Slack profile");
    return S("slack", "Slack", "message", "Slack");
  }
  if (h.endsWith(".atlassian.net") || h.endsWith(".jira.com")) {
    const key = /\b([A-Z][A-Z0-9_]+-\d+)\b/.exec(u.pathname + "?" + u.search)?.[1];
    if (p[0] === "wiki") {
      const i = p.indexOf("pages");
      const slug = i >= 0 ? p[i + 2] : undefined;
      return S("confluence", "Confluence", "page", slug ? words(slug) : p[1] === "spaces" && p[2] ? `${p[2]} space` : "Confluence page");
    }
    if (key) return S("jira", "Jira", "ticket", key);
    return S("jira", "Jira", "ticket", p.includes("boards") ? "Jira board" : "Jira");
  }
  if (h === "trello.com") return S("trello", "Trello", "board", p[2] ? words(p[2]) : p[0] === "c" ? "Trello card" : "Trello board");
  if (h === "docs.google.com") {
    const kind = p[0];
    if (kind === "document") return S("gdoc", "Google Docs", "doc", "Google Doc");
    if (kind === "spreadsheets") return S("gsheet", "Google Sheets", "sheet", "Google Sheet");
    if (kind === "presentation") return S("gslides", "Google Slides", "slides", "Google Slides");
    if (kind === "forms") return S("gform", "Google Forms", "form", "Google Form");
    return S("gdrive", "Google Drive", "file", "Google Drive file");
  }
  if (h === "drive.google.com") return S("gdrive", "Google Drive", p.includes("folders") ? "folder" : "file", p.includes("folders") ? "Drive folder" : "Drive file");
  if (h === "mail.google.com") return S("gmail", "Gmail", "message", "Gmail message");
  if (h === "calendar.google.com") return S("gcal", "Google Calendar", "calendar", "Calendar event");
  if (h === "meet.google.com") return S("meet", "Google Meet", "video", p[0] ? `Meet ${p[0]}` : "Google Meet");
  if (h === "zoom.us" || h.endsWith(".zoom.us")) return S("zoom", "Zoom", "video", p[0] === "j" || p[0] === "my" ? "Zoom meeting" : p[0] === "rec" ? "Zoom recording" : "Zoom");
  if (h === "loom.com") {
    const slug = p[1]?.replace(/-?[0-9a-f]{32}$/, "");
    return S("loom", "Loom", "video", slug ? cap(words(slug)) : "Loom video");
  }
  if (h === "github.com" || h === "gitlab.com") {
    const name = h === "github.com" ? "GitHub" : "GitLab";
    const svc = h === "github.com" ? "github" : "gitlab";
    const [o, r, kind, n] = p.filter((x) => x !== "-");
    if (o && r && n && /^(pull|pulls|issues|merge_requests)$/.test(kind ?? "")) return S(svc, name, "code", `${o}/${r}#${n}`);
    if (o && r && kind === "commit" && n) return S(svc, name, "code", `${o}/${r}@${n.slice(0, 7)}`);
    if (o && r) return S(svc, name, "code", `${o}/${r}`);
    return S(svc, name, "code", o ?? name);
  }
  if (h === "figma.com") {
    const slug = p[0] && /^(file|design|board|proto|slides|make)$/.test(p[0]) ? p[2] : undefined;
    return S("figma", "Figma", "design", slug ? words(slug) : "Figma file");
  }
  if (h === "notion.so" || h.endsWith(".notion.site")) {
    const last = p[p.length - 1]?.replace(/-?[0-9a-f]{32}$/, "");
    return S("notion", "Notion", "page", last ? words(last) : "Notion page");
  }
  if (h === "linear.app") {
    const key = p.find((x) => /^[A-Z][A-Z0-9]+-\d+$/.test(x));
    return S("linear", "Linear", "ticket", key ?? "Linear");
  }
  if (h.endsWith("salesforce.com") || h.endsWith("force.com")) return S("salesforce", "Salesforce", "account", "Salesforce record");
  if (h === "app.hubspot.com") return S("hubspot", "HubSpot", "account", "HubSpot record");
  if (h === "youtube.com" || h === "youtu.be") return S("youtube", "YouTube", "video", "YouTube video");
  if (h === "mailto") return S("mail", "Email", "person", u.pathname);

  // Anything else: the site, plus the last path segment when it reads like a name.
  const last = p[p.length - 1];
  const readable = last && !/^[0-9a-f-]{8,}$/i.test(last) && !/^\d+$/.test(last) ? words(last.replace(/\.(html?|php|aspx?)$/i, "")) : "";
  return S("web", h, "link", readable && readable.length <= 60 ? `${h} › ${readable}` : h);
}

/** Describe a link for display. `text` is the link's own text (markdown label / anchor text), if any. */
export function describeLink(href: string, text?: string): SmartLink | null {
  const raw = (href ?? "").trim();
  const t = (text ?? "").trim();
  const ref = parseRef(raw);
  if (ref) {
    return { url: raw, service: "ref", serviceName: cap(ref.type), icon: REF_ICONS[ref.type] ?? "link", label: t || cap(ref.type), bare: !t, ref };
  }
  if (/^mailto:/i.test(raw)) {
    const addr = raw.slice(7).split("?")[0];
    return { url: raw, service: "mail", serviceName: "Email", icon: "person", label: t && t !== raw ? t : addr, bare: false };
  }
  let u: URL;
  try { u = new URL(/^www\./i.test(raw) ? `https://${raw}` : raw); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const d = derive(u);
  const bare = !t || t === raw || t === u.href || looksLikeUrl(t);
  const favicon = (FAVICON_SERVICES as readonly string[]).includes(d.service) ? d.service : `host:${u.hostname.toLowerCase()}`;
  return { url: raw, ...d, label: bare ? d.label : t, bare, favicon };
}
