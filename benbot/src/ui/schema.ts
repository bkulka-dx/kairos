// Rich chat components the model can render. Each one becomes an MCP tool (show_* / ask_*);
// the client renders the tool call as a card instead of a tool row.
// Apps add their own with the same shape (see ComponentDef) and a matching React renderer.
import { z } from "zod";

export type ComponentDef = {
  /** Tool name the model calls, e.g. "show_tickets". Defaults to show_<kind> / ask_<kind>. */
  tool?: string;
  description: string;
  /** Zod raw shape for the tool input. */
  input: z.ZodRawShape;
  /** Interactive components wait for the user: the model ends its turn and the answer arrives as the next message. */
  interactive?: boolean;
};

const url = z.string().describe("http(s) URL, or a path on this app");
const tone = z.enum(["neutral", "good", "warn", "bad", "info"]);

export const tickets = {
  description: "Show one or more tickets / issues / numbered work items as cards (Jira issues, support tickets, PRs, tasks in other systems).",
  input: {
    title: z.string().optional(),
    items: z.array(z.object({
      key: z.string().describe('Ticket number, e.g. "ENG-123" or "#482"'),
      title: z.string(),
      status: z.string().optional(),
      status_tone: tone.optional(),
      type: z.string().optional().describe("Bug, Story, Incident…"),
      priority: z.string().optional(),
      assignee: z.string().optional(),
      updated: z.string().optional().describe("ISO date or short text"),
      url: url.optional(),
    })).min(1),
  },
} satisfies ComponentDef;

export const choices = {
  description: "Ask the user to pick from options (single or multi-select). An 'Other' option with a text box is always added at the end, so don't include one. Use instead of listing options in prose when you need a decision. End your turn after calling; the answer arrives as the next message.",
  interactive: true,
  input: {
    question: z.string(),
    options: z.array(z.object({ id: z.string(), label: z.string(), description: z.string().optional() })).min(2).max(12),
    multi: z.boolean().optional().describe("Allow selecting several"),
    allow_other: z.boolean().optional().describe("Ignored: an 'Other' option with a text box is always added; don't add your own"),
  },
} satisfies ComponentDef;

export const context = {
  description: "Show the sources/context you pulled in to answer (documents, records, pages, search hits), as compact cards the user can open.",
  input: {
    title: z.string().optional(),
    items: z.array(z.object({
      title: z.string(),
      kind: z.string().optional().describe("Doc, Page, Record, Search result…"),
      source: z.string().optional().describe("Where it came from, e.g. Confluence, a site name"),
      snippet: z.string().optional(),
      url: url.optional(),
    })).min(1),
  },
} satisfies ComponentDef;

export const files = {
  description: "Show files (or file excerpts) as cards with path, line range and an optional snippet.",
  input: {
    items: z.array(z.object({
      path: z.string(),
      lines: z.string().optional().describe('e.g. "12-40"'),
      language: z.string().optional(),
      snippet: z.string().optional(),
      note: z.string().optional(),
    })).min(1),
  },
} satisfies ComponentDef;

export const image = {
  description: "Show a single image.",
  input: { src: url, alt: z.string().optional(), caption: z.string().optional(), link: url.optional() },
} satisfies ComponentDef;

export const video = {
  description: "Show a video: a direct file (mp4/webm) or a YouTube/Vimeo/Loom link.",
  input: { src: url, title: z.string().optional(), poster: url.optional(), caption: z.string().optional() },
} satisfies ComponentDef;

export const gallery = {
  description: "Show several images as a gallery the user can click through.",
  input: {
    title: z.string().optional(),
    items: z.array(z.object({ src: url, alt: z.string().optional(), caption: z.string().optional(), link: url.optional() })).min(1),
  },
} satisfies ComponentDef;

export const form = {
  description: "Ask the user to fill in a form (several fields at once). End your turn after calling; the submitted values arrive as the next message.",
  interactive: true,
  input: {
    title: z.string(),
    description: z.string().optional(),
    fields: z.array(z.object({
      name: z.string(),
      label: z.string(),
      type: z.enum(["text", "textarea", "number", "date", "datetime", "email", "url", "select", "multiselect", "checkbox"]),
      options: z.array(z.string()).optional().describe("For select / multiselect. An 'Other' choice with a text box is always added; don't include one."),
      required: z.boolean().optional(),
      placeholder: z.string().optional(),
      default: z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]).optional(),
      help: z.string().optional(),
    })).min(1),
    submit_label: z.string().optional(),
  },
} satisfies ComponentDef;

export const event = {
  description: "Show calendar events / meetings as cards.",
  input: {
    items: z.array(z.object({
      title: z.string(),
      start: z.string().describe("ISO date-time, or YYYY-MM-DD for all-day"),
      end: z.string().optional(),
      all_day: z.boolean().optional(),
      location: z.string().optional(),
      url: url.optional(),
      calendar: z.string().optional(),
      attendees: z.array(z.string()).optional(),
      description: z.string().optional(),
    })).min(1),
  },
} satisfies ComponentDef;

export const stats = {
  description: "Show key numbers as stat tiles (KPIs, counts, money, percentages), with optional change and trend.",
  input: {
    title: z.string().optional(),
    items: z.array(z.object({
      label: z.string(),
      value: z.string().describe("Pre-formatted, e.g. \"$1.2M\", \"42\", \"98.5%\""),
      delta: z.string().optional().describe('e.g. "+12%" or "-3 this week"'),
      trend: z.enum(["up", "down", "flat"]).optional(),
      tone: tone.optional().describe("good = green, bad = red; defaults from trend"),
      hint: z.string().optional(),
    })).min(1).max(8),
  },
} satisfies ComponentDef;

export const BUILTIN_COMPONENTS = { tickets, choices, context, files, image, video, gallery, form, event, stats } as const satisfies Record<string, ComponentDef>;

type Shape<D extends { input: z.ZodRawShape }> = z.infer<z.ZodObject<D["input"]>>;
export type TicketsData = Shape<typeof tickets>;
export type ChoicesData = Shape<typeof choices>;
export type ContextData = Shape<typeof context>;
export type FilesData = Shape<typeof files>;
export type ImageData = Shape<typeof image>;
export type VideoData = Shape<typeof video>;
export type GalleryData = Shape<typeof gallery>;
export type FormData = Shape<typeof form>;
export type EventData = Shape<typeof event>;
export type StatsData = Shape<typeof stats>;
export type FormField = FormData["fields"][number];

/** Answers to the built-in interactive components. */
export type ChoicesAnswer = { selected: string[]; other?: string };
export type FormAnswer = Record<string, string | number | boolean | string[]>;

export const toolName = (kind: string, def: ComponentDef) => def.tool ?? `${def.interactive ? "ask" : "show"}_${kind}`;
