// When each background job started (server only; survives dev hot reloads). Read by lib/jobs.ts for elapsed times.
const g = globalThis as unknown as { __jobStart?: Record<string, number> };
export const markStart = (id: string) => { (g.__jobStart ??= {})[id] = Date.now(); };
export const startedAt = (id: string) => g.__jobStart?.[id];
