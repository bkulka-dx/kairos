"use client";
// The React hook for lib/autoGloss.ts's registry, split out so that file (imported by lib/dxGlossary.ts, which server
// code also imports) never pulls React's client-only APIs into a server module.
import { useEffect, useSyncExternalStore } from "react";
import type { GlossaryTerm } from "./dxGlossary";
import { autoGlossFor, requestAutoGloss, subscribeAutoGloss } from "./autoGloss";

/** This text's auto-detected terms. Fetches them (once) when `enabled`; otherwise always empty. */
export function useAutoGloss(text: string, enabled: boolean): GlossaryTerm[] {
  const key = enabled ? text.trim() : "";
  const snapshot = () => autoGlossFor(key);
  const terms = useSyncExternalStore(subscribeAutoGloss, snapshot, snapshot);
  useEffect(() => { if (key) requestAutoGloss(key); }, [key]);
  return terms;
}
