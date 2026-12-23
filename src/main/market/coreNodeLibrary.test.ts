/**
 * On Linux the Node of the bundled Core needs a library that ships beside it (libatomic), and a computer may not have one of
 * its own. The .deb depends on it, an AppImage cannot. So whatever Market starts on that Node is told where it is.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicCatalogClient } from "./marketFind.js";
import { MarketHost } from "./marketHost.js";

const LIBRARIES = "/opt/AgenC/resources/agenc-core/node_modules/.agenc-node/lib";

describe.skipIf(process.platform === "win32")("Core's Node on a computer without the library it needs", () => {
  let root: string, node: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "agenc-core-library-"));
    node = join(root, "node");
    // What the system's loader does.
    writeFileSync(node, `#!/bin/sh
[ "$LD_LIBRARY_PATH" = "${LIBRARIES}" ] || { echo "$0: error while loading shared libraries: libatomic.so.1" >&2; exit 127; }
exec "${process.execPath}" "$@"
`, { mode: 0o755 });
  });
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });

  it("runs the wallet", async () => {
    const started = join(root, "started.json"), service = join(root, "service.mjs");
    writeFileSync(service, `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(started)}, process.argv[2] + "\\n");`);
    const lines: string[] = [];
    const host = new MarketHost({
      userDataPath: mkdtempSync(join(root, "data-")),
      resolveService: () => ({ file: service, kind: "checkout" }),
      resolveNode: () => node,
      serviceEnv: () => ({ PATH: process.env.PATH, HOME: root, LD_LIBRARY_PATH: LIBRARIES }),
      unlockSecret: () => randomBytes(32),
      earnExecutor: () => null, onState: () => {}, onEvent: () => {}, log: line => { lines.push(line); },
    });
    try {
      // The stand-in service ends at once. That it was started is what counts here.
      await host.ensureStarted().catch(() => {});
      expect(lines.join("\n")).not.toMatch(/no runtime/);
      expect(host.state.message).not.toBe("The runtime Market needs could not be found on this computer.");
      expect(readFileSync(started, "utf8")).toContain("serve");
    } finally { await host.stop(); }
  });

  it("runs the public search", async () => {
    const service = join(root, "discovery.mjs");
    writeFileSync(service, 'process.on("message", m => process.send({ id: m.id, page: { services: [], total: 7 } }));\n');
    const client = createPublicCatalogClient(service, node, LIBRARIES);
    try { expect(await client.search({ limit: 1 } as Parameters<typeof client.search>[0])).toMatchObject({ total: 7 }); } finally { client.close(); }
  });
});
