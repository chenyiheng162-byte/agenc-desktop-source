/**
 * Bundles the test chain and the wallet service from the agenc-protocol checkout beside this repository, once per
 * state of their sources. Tests only.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, type Plugin } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
export const protocolDir = resolve(process.env.AGENC_PROTOCOL_DIR ?? join(here, "../../../../../../agenc-protocol"));
const walletDir = join(protocolDir, "packages/agenc-wallet");
const needed = [join(walletDir, "src/wallet.ts"), join(protocolDir, "packages/sdk-ts/dist/index.js"), join(protocolDir, "packages/agenc-worker/dist/index.js"),
  join(protocolDir, "packages/sdk-ts/testing-assets/agenc_coordination.so"), join(protocolDir, "node_modules/litesvm")];

/** What is missing for a world, or null. Tests use it with `describe.skipIf(worldMissing)`. */
export const worldMissing: string | null = (() => {
  const missing = needed.find(file => !existsSync(file));
  return missing ? `The local marketplace needs a built agenc-protocol checkout (AGENC_PROTOCOL_DIR). Missing: ${missing}` : null;
})();
if (worldMissing) console.warn(worldMissing);

/** This checkout has the guard and the limits, so bots in a world get them from the wallet service itself. Else stand-in.ts plays both. */
export const guardBuilt: boolean = (() => {
  const has = (file: string, word: string) => {
    const path = join(walletDir, "src", file);
    return existsSync(path) && readFileSync(path, "utf8").includes(word);
  };
  return has("owner-guard.ts", "\"owner-guard-v1\"") && has("client/limits.ts", "\"standing-limits-v1\"");
})();

function fingerprint(): string {
  const hash = createHash("sha256").update(protocolDir);
  const add = (file: string) => { const { size, mtimeMs } = statSync(file); hash.update(`${file}\n${size}\n${mtimeMs}\n`); };
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1))
      if (entry.isDirectory()) walk(join(folder, entry.name)); else add(join(folder, entry.name));
  };
  walk(join(walletDir, "src"));
  for (const file of needed.slice(1, 4)) add(file);
  for (const name of readdirSync(here)) if (/\.(mjs|cjs)$/.test(name)) hash.update(readFileSync(join(here, name)));
  return hash.digest("hex").slice(0, 24);
}

/** The wallet's own sources go into the bundle. Its packages stay files of the checkout, one copy for all. */
const fromCheckout: Plugin = {
  name: "agenc-protocol",
  setup(tools) {
    tools.onResolve({ filter: /^agenc-wallet\// }, ({ path }) => ({ path: join(walletDir, "src", path.slice("agenc-wallet/".length).replace(/\.js$/, ".ts")) }));
    tools.onResolve({ filter: /^(@tetsuo-ai\/|@solana|@napi-rs\/|litesvm$|@noble\/)/ }, async ({ path, kind, pluginData }) => {
      if (pluginData === "checkout") return undefined;
      const found = await tools.resolve(path, { resolveDir: walletDir, kind, pluginData: "checkout" });
      return found.errors.length ? found : { path: pathToFileURL(found.path).href, external: true };
    });
  },
};

export interface Programs { market: string; wallet: string; clock: string }
let built: Promise<Programs> | undefined;

export function programs(): Promise<Programs> {
  return built ??= (async () => {
    if (worldMissing) throw new Error(worldMissing);
    const target = join(tmpdir(), "agenc-bot-test-" + fingerprint());
    const files = { market: join(target, "market.mjs"), wallet: join(target, "wallet.mjs"), clock: join(here, "clock.cjs") };
    if (existsSync(files.market) && existsSync(files.wallet)) return files;
    mkdirSync(tmpdir(), { recursive: true });
    const staged = mkdtempSync(join(tmpdir(), "agenc-bot-build-"));
    try {
      await build({
        entryPoints: { market: join(here, "market-process.mjs"), wallet: join(here, "wallet-process.mjs") },
        outdir: staged, outExtension: { ".js": ".mjs" }, bundle: true, platform: "node", format: "esm", target: "node22",
        plugins: [fromCheckout], logLevel: "warning",
        banner: { js: "import { createRequire as __nodeRequire } from 'node:module'; const require = __nodeRequire(import.meta.url);" },
      });
      // Another test process may have been faster. Its files are the same.
      try { renameSync(staged, target); } catch (error) { if (!existsSync(files.wallet)) throw error; }
    } finally { rmSync(staged, { recursive: true, force: true }); }
    return files;
  })();
}
