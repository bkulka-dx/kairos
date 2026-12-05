// Test loader (`npm test`): Node runs the TypeScript sources with type stripping. This hook maps the app's `@/` alias and
// adds the `.ts` extension the sources leave off. Files using TS-only runtime syntax (enums, parameter properties) can't load.
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TASKS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

registerHooks({
  resolve(spec, ctx, next) {
    if (spec.startsWith("@/")) spec = pathToFileURL(path.join(TASKS, spec.slice(2))).href;
    try {
      return next(spec, ctx);
    } catch (e) {
      if (/^(\.|file:)/.test(spec) && !/\.[cm]?[jt]sx?$/.test(spec)) {
        for (const ext of [".ts", ".tsx", "/index.ts"]) { try { return next(spec + ext, ctx); } catch {} }
      }
      throw e;
    }
  },
});
