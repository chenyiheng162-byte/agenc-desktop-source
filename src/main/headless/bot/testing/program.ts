/** Builds the program itself, once per state of its sources, for tests that start and kill whole processes. */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "../../../../..");

/** The options every build of the program uses: one file, only what Node has built in stays outside. */
export const PROGRAM_BUILD = {
  bundle: true, platform: "node", format: "esm", target: "node24", logLevel: "warning",
  define: { __AGENC_CODEX_PLAN_PAID_JOBS__: "true" },
  banner: { js: "import { createRequire as __nodeRequire } from 'node:module'; const require = __nodeRequire(import.meta.url);" },
} as const;

function fingerprint(): string {
  const hash = createHash("sha256");
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) {
      const file = join(folder, entry.name);
      if (entry.isDirectory()) walk(file); else if (!/\.test\.ts$/.test(entry.name)) hash.update(file).update(readFileSync(file));
    }
  };
  walk(join(here, ".."));
  walk(join(root, "src/vendor/agenc-wallet"));
  return hash.digest("hex").slice(0, 24);
}

const built = new Map<string, Promise<string>>();
/** `entry`: main.ts, or a test's own start file in testing/. Answers the path of the one bundled file. */
export function program(entry = "main.ts"): Promise<string> {
  const old = built.get(entry);
  if (old) return old;
  const made = (async () => {
    const target = join(tmpdir(), `agenc-bot-program-${fingerprint()}-${entry.replace(/\W/g, "-")}`);
    const file = join(target, "agenc-market.mjs");
    if (existsSync(file)) return file;
    const staged = mkdtempSync(join(tmpdir(), "agenc-bot-program-"));
    try {
      await build({ ...PROGRAM_BUILD, entryPoints: [join(here, "..", entry)], outfile: join(staged, "agenc-market.mjs"), absWorkingDir: root });
      try { renameSync(staged, target); } catch (error) { if (!existsSync(file)) throw error; }
    } finally { rmSync(staged, { recursive: true, force: true }); }
    return file;
  })();
  built.set(entry, made);
  return made;
}
