import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { windowTests } from "./window-tests.mjs";

function project(t, files) {
  const root = mkdtempSync(join(tmpdir(), "agenc-window-tests-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("finds a test that starts Electron by itself or through helpers, by the name its build gives them", (t) => {
  const root = project(t, {
    "tests/direct.test.ts": 'const electron = createRequire(import.meta.url)("electron") as string;',
    "tests/helped.test.ts": 'import { open } from "./helpers/open.js";',
    "tests/helpers/open.ts": 'export { open } from "./window.mjs";',
    "tests/helpers/window.mjs": 'export const open = () => spawn("node_modules/electron/dist/electron");',
    "src/main/deep/nested.test.ts": 'import { open } from "../../../tests/helpers/open.js";',
    "tests/plain.test.ts": 'import { sum } from "../src/main/sum.js";\nimport { wait } from "./helpers/wait.js";',
    "tests/helpers/wait.ts": 'import "./plain-circle.js";',
    "tests/helpers/plain-circle.ts": 'import "./wait.js";',
    "src/main/sum.ts": 'import { app } from "electron";',
    "tests/node_modules/other/some.test.ts": 'require("electron") as string',
  });
  assert.deepEqual(windowTests(root), ["src/main/deep/nested.test.ts", "tests/direct.test.ts", "tests/helped.test.ts"]);
});

test("the app's files that name Electron start nothing", (t) => {
  const root = project(t, {
    "src/main/window.ts": 'import { BrowserWindow } from "electron";\nexport const path = "electron/dist";',
    "src/main/window.test.ts": 'import "./window.js";',
    "tests/none.test.ts": "",
  });
  assert.deepEqual(windowTests(root), []);
});

test("this project's window tests are known, and the two groups are what the commands and the public checks run", () => {
  const known = windowTests(join(import.meta.dirname, ".."));
  for (const path of ["tests/desktop-controls-native.test.ts", "tests/chat-accessibility-electron.test.ts"]) assert.ok(known.includes(path), path);
  assert.ok(!known.includes("tests/market-chosen-work.test.ts"));
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(scripts["test:files"], /--project files --fileParallelism/);
  assert.match(scripts["test:windows"], /--project windows$/);
});

test("the page without a window and the headless Market have their tests in a command", () => {
  const { scripts } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  for (const file of ["web", "headless-market", "headless-chat"]) assert.ok(scripts["test:web"]?.includes(`scripts/${file}.test.mjs`), file);
  assert.ok(scripts["test:packaging"].includes("src/main/headless/chat-cards/index.test.mjs"));
});
