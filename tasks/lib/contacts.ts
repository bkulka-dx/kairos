// External meeting contacts (server, pure): attendees from outside your company become People, and their company an
// Account (created when no existing account matches). Used by the Google Calendar sync (lib/gcal.ts).
//
// Internal = your own calendar identity's domain, domains in GCAL_INTERNAL_DOMAINS, and the domains of people already in
// the app with no account (colleagues imported from Slack etc.), plus their subdomains. Personal mail (gmail, outlook…)
// gets a Person but no Account. Existing People and Accounts are never overwritten: only their empty fields are filled.
import { COLORS, uid, type Account, type Person, type State } from "./model";

export type Guest = { email: string; name?: string };

const FREE_MAIL = new Set(["gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "gmx.de", "mail.com", "zoho.com", "yandex.com", "qq.com", "163.com"]);
// Calendar plumbing, not people.
const NOT_PEOPLE = /(?:^|\.)(?:calendar\.google\.com|resource\.calendar\.google\.com|group\.calendar\.google\.com)$/;
const NOT_PEOPLE_LOCAL = /^(?:no-?reply|do-?not-?reply|calendar|notifications?|invites?)$/i;
// Two-part public suffixes, so "acme.co.uk" is Acme, not "Co".
const SUFFIX2 = /\.(?:co|com|net|org|gov|edu|ac|or|ne|gob|gouv)\.[a-z]{2}$/;

const lc = (s?: string | null) => (s ?? "").trim().toLowerCase();
export const domainOf = (email: string) => lc(email.split("@")[1]);
const hostOf = (u?: string) => { try { return u ? new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.toLowerCase().replace(/^www\./, "") : ""; } catch { return ""; } };
const under = (d: string, set: Set<string>) => [...set].some((x) => d === x || d.endsWith(`.${x}`));

/** The registrable part of a domain: mail.eu.acme.co.uk → acme.co.uk. */
export function baseDomain(d: string) {
  const parts = d.split(".");
  return parts.slice(-(SUFFIX2.test(d) ? 3 : 2)).join(".");
}

/** acme-corp.com → "Acme Corp", pzu.pl → "PZU" (short names read as acronyms). */
export function companyName(domain: string) {
  const label = baseDomain(domain).split(".")[0] ?? domain;
  if (label.length <= 4 && !label.includes("-")) return label.toUpperCase();
  return label.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}

/** "Jan Kowalski" from the invite, else jan.kowalski@ → "Jan Kowalski". */
export function personName(g: Guest) {
  const n = g.name?.trim();
  if (n && !n.includes("@")) return n;
  const local = g.email.split("@")[0].replace(/\+.*$/, "");
  return local.split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || g.email;
}

/** Domains that count as your own company. */
export function internalDomains(S: State, selfEmails: string[], extra = process.env.GCAL_INTERNAL_DOMAINS ?? "") {
  const out = new Set<string>();
  for (const e of selfEmails) if (e.includes("@")) out.add(baseDomain(domainOf(e)));
  for (const d of extra.split(",")) if (d.trim()) out.add(lc(d).replace(/^@/, ""));
  // Colleagues: people you added with no account link (Slack imports, your team).
  for (const p of S.people) if (p.email?.includes("@") && !p.accountId) { const d = baseDomain(domainOf(p.email)); if (!FREE_MAIL.has(d)) out.add(d); }
  return out;
}

export const isExternal = (email: string, internal: Set<string>) => {
  const d = domainOf(email);
  return !!d && !under(d, internal) && !NOT_PEOPLE.test(d) && !NOT_PEOPLE_LOCAL.test(email.split("@")[0]);
};

function findAccount(S: State, domain: string, name: string): Account | undefined {
  const base = baseDomain(domain);
  return S.accounts.find((a) => { const h = hostOf(a.website); return !!h && (h === base || h === domain || baseDomain(h) === base); })
    ?? S.accounts.find((a) => a.contacts.some((c) => c.email && baseDomain(domainOf(c.email)) === base))
    ?? S.accounts.find((a) => lc(a.name) === lc(name));
}

export type ContactsResult = {
  state: State;
  /** Person id for every guest email that has one (new or existing, external or internal). */
  personByEmail: Map<string, string>;
  /** The account of the meeting's external guests (the first one found), if any. */
  accountId: string | null;
  createdPeople: string[];
  createdAccounts: string[];
};

/**
 * Make sure every external guest is a Person (linked to their company's Account) and every company domain an Account.
 * `context` (the meeting title and day) goes into a new person's notes.
 */
export function upsertContacts(S: State, guests: Guest[], internal: Set<string>, context?: string): ContactsResult {
  let state = S;
  const personByEmail = new Map<string, string>();
  const createdPeople: string[] = [], createdAccounts: string[] = [];
  let accountId: string | null = null;

  for (const g of guests) {
    const email = lc(g.email);
    if (!email.includes("@")) continue;
    const existing = state.people.find((p) => lc(p.email) === email);
    const external = isExternal(email, internal);
    if (!external) { if (existing) personByEmail.set(email, existing.id); continue; }

    // Company → account (none for personal mail).
    const d = domainOf(email);
    let acct: Account | undefined;
    if (!FREE_MAIL.has(baseDomain(d))) {
      const name = existing?.company?.trim() || companyName(d);
      acct = (existing?.accountId ? state.accounts.find((a) => a.id === existing.accountId) : undefined) ?? findAccount(state, d, name);
      if (!acct) {
        acct = { id: uid(), name, color: COLORS[state.accounts.length % COLORS.length], health: "healthy", website: baseDomain(d), notes: "", contacts: [], created: Date.now() };
        state = { ...state, accounts: [...state.accounts, acct] };
        createdAccounts.push(name);
      } else if (!acct.website) {
        const a = acct;
        acct = { ...a, website: baseDomain(d) };
        state = { ...state, accounts: state.accounts.map((x) => (x.id === a.id ? acct! : x)) };
      }
      accountId ??= acct.id;
    }

    // Person: new, or fill the empty fields of the existing one.
    let person: Person;
    if (existing) {
      const patch: Partial<Person> = {};
      if (acct && !existing.accountId) patch.accountId = acct.id;
      if (acct && !existing.company) patch.company = acct.name;
      person = Object.keys(patch).length ? { ...existing, ...patch } : existing;
      if (person !== existing) state = { ...state, people: state.people.map((p) => (p.id === existing.id ? person : p)) };
    } else {
      person = {
        id: uid(), name: personName({ email, name: g.name }), email, created: Date.now(),
        ...(acct && { company: acct.name, accountId: acct.id }),
        ...(context && { notes: `<p>First seen in ${escHtml(context)}.</p>` }),
      };
      state = { ...state, people: [...state.people, person] };
      createdPeople.push(person.name);
    }
    personByEmail.set(email, person.id);

    // The account's contact list (what the Accounts page shows).
    if (acct && !acct.contacts.some((c) => lc(c.email) === email)) {
      const a = state.accounts.find((x) => x.id === acct!.id)!;
      const contact = { id: uid(), name: person.name, email, ...(person.role && { role: person.role }) };
      state = { ...state, accounts: state.accounts.map((x) => (x.id === a.id ? { ...a, contacts: [...a.contacts, contact] } : x)) };
    }
  }
  return { state, personByEmail, accountId, createdPeople, createdAccounts };
}

const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
