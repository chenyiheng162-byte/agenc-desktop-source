import { startTimes } from "./startTimes.js";
import { execFile, spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { dirname, join } from "node:path";

const tool = "/usr/bin/codesign";
const options = { encoding: "utf8", shell: false, timeout: 30_000, killSignal: "SIGKILL" } as const;
const args = (root: string) => ["--verify", "--deep", "--strict", root];

interface Result {
  status: number | null;
  stderr: string;
  error?: Error;
}
type Runner<T> = (file: string, args: string[], settings: typeof options) => T;

const runChild: Runner<Promise<Result>> = (file, args, settings) => new Promise(resolve => {
  execFile(file, args, settings, (error, _, stderr) => {
    if (!error) resolve({ status: 0, stderr });
    else if (typeof error.code === "number" && error.code !== 0) resolve({ status: error.code, stderr });
    else resolve({ status: null, stderr, error });
  });
});

function requireSuccess(result: Result): void {
  if (result.status !== 0 || result.error) {
    throw new Error(`Packaged AgenC app signature is invalid: ${result.stderr || result.error || "codesign failed"}`);
  }
}

// Capture both packaged programs up front, before either resolver runs. A
// different manifest path must also be covered before that program can run.
function identity(root: string, program?: string): string | undefined {
  const contents = join(root, "Contents");
  const files = new Set([
    join(contents, "_CodeSignature/CodeResources"),
    join(contents, "Info.plist"),
    dirname(dirname(process.execPath)) === contents ? process.execPath : join(contents, "MacOS/AgenC"),
    join(contents, "Resources/agenc-core/node_modules/.agenc-node/bin/node"),
    join(contents, "Resources/agenc-whisper/bin/whisper-cli"),
  ]);
  if (program) files.add(program);
  const stamps = [];
  try {
    for (const path of files) {
      const file = lstatSync(path, { bigint: true });
      if (!file.isFile()) return undefined;
      stamps.push([path, file.dev, file.ino, file.size, file.mtimeNs, file.ctimeNs].join(":"));
    }
  } catch {
    return undefined;
  }
  return stamps.join("\0");
}

export function createAppSignature(
  run: Runner<Promise<Result>>,
  sync: Runner<Result>,
  platform: NodeJS.Platform,
) {
  const good = new Map<string, string>();
  const pending = new Map<string, { before?: string; check: Promise<void> }>();

  function remember(root: string, before: string | undefined, program?: string) {
    if (!before) return;
    if (before !== identity(root, program)) {
      throw new Error("Packaged AgenC app signature is invalid: app changed during verification");
    }
    good.set(root, before);
  }

  function verify(root: string): Promise<void> {
    const before = identity(root);
    if (before && good.get(root) === before) return Promise.resolve();
    good.delete(root);
    const current = pending.get(root);
    if (current && current.before === before) return current.check;
    const check = run(tool, args(root), options).then(result => {
      requireSuccess(result);
      remember(root, before);
    }).finally(() => {
      if (pending.get(root)?.check === check) pending.delete(root);
    });
    pending.set(root, { before, check });
    return check;
  }

  return {
    verify,
    wait(resourcesPath = process.resourcesPath): Promise<void> {
      if (platform !== "darwin") return Promise.resolve();
      const root = dirname(dirname(resourcesPath));
      if (!root.endsWith(".app")) return Promise.reject(new Error("Packaged AgenC Core is not inside a macOS app bundle"));
      return verify(root);
    },
    verifySync(root: string, program?: string): void {
      const before = identity(root, program);
      if (before && good.get(root) === before) return;
      good.delete(root);
      // A synchronous caller cannot wait on a child callback on this thread.
      requireSuccess(sync(tool, args(root), options));
      remember(root, before, program);
    },
  };
}

export const appSignature = createAppSignature(runChild, (file, args, settings) => spawnSync(file, args, settings), process.platform);


// Only the packaged Mac lock winner starts the child. Keep the synchronous
// checks in the resolvers as the final guard, including for earlier launches.
export let waitForAppSignature: (() => Promise<void>) | undefined;

export function startAppSignatureCheck(): void {
  waitForAppSignature = () => appSignature.wait();
  // Each consumer reports a failure in its own words and can retry later.
  const check = waitForAppSignature();
  if (startTimes) void check.then(() => startTimes?.mark("signatureDone"), () => {});
  else void check.catch(() => {});
}
