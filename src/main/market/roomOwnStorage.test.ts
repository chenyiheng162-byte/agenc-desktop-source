// Issue 56, 0.1.38 on a Mac: the job room's self-test said "Check your DeepSeek key in dsh. Open dsh web and go to
// Settings > Models." while dsh was signed in, because Desktop could not open its own saved choice. Held here: where
// Desktop's own storage is why a room gets no login, every place says that, and what is wrong with the agent's own
// login is still said as before.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isRoomLoginLine, readRoomLoginRecord, roomLoginRecord, roomLoginWords } from "../../shared/paidAgent.js";
import { NO_DELIVERY_LINE_CHARS, noDeliveryLine, plainJobFailure } from "./jobFailure.js";
import { serveJobKeys } from "./jobKeys.js";
import { readJobKeys } from "./jobRoom/jobKeysClient.js";
import { markPaidAgentRefused, paidAgentStore } from "./paidAgent.js";
import { ROOM_CHECK_UNKNOWN, roomCheckWords, SELF_TEST_FAILED, SELF_TEST_UNFINISHED, selfTestFailure } from "./roomCheckWords.js";

const LINE = "AgenC could not read its own saved choice for paid jobs. Quit AgenC and open it again. If this stays, choose AgenC Core in Settings > Market, then your agent again.";
const key = "invented-agent-key-0001";
const account = "d3d9b469-ac50-459c-9423-e57d06382725";
const claude = { id: "claude" as const, verifyIdentity: async () => {}, renew: async () => { throw new Error("not asked"); },
  current: async () => ({ subject: account, access: "invented-claude-access-token", expires: Date.now() + 3_600_000 }) };

const folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

type Start = "same key" | "no storage" | "another key" | "another key, noise";
/** A profile's paid agent as each start of the app reads it. */
function profile() {
  const folder = mkdtempSync(join(tmpdir(), "agenc-own-storage-"));
  folders.push(folder);
  let dshKey: string | null = key;
  const start = (kind: Start) => paidAgentStore(folder, {
    isEncryptionAvailable: () => kind !== "no storage",
    encryptString: (value) => { if (kind === "no storage") throw new Error("no storage"); return Buffer.from(value).reverse(); },
    decryptString: (value) => {
      if (kind === "another key") throw new Error("Error while decrypting the ciphertext");
      return kind === "same key" ? Buffer.from(value).reverse().toString() : "\u0003x\ufffd";
    },
  }, { claude }, { dsh: async () => dshKey, grok: async () => key });
  return { folder, start, dshKey: (next: string | null) => { dshKey = next; } };
}
const choose = {
  dsh: (store: ReturnType<typeof paidAgentStore>) => store.saveOwn("dsh", key),
  "claude-code": async (store: ReturnType<typeof paidAgentStore>) => store.saveHost("claude-code", await claude.current()),
  "codex-api": (store: ReturnType<typeof paidAgentStore>) => store.save("codex-api", key),
  opencode: (store: ReturnType<typeof paidAgentStore>) => store.save("opencode", key),
};

describe("a job room that gets no login because of Desktop's own storage", () => {
  it.each((Object.keys(choose) as (keyof typeof choose)[]).flatMap((agent) =>
    (["no storage", "another key", "another key, noise"] as const).map((kind) => [agent, kind] as const)))("%s with %s", async (agent, kind) => {
    const { start } = profile();
    await choose[agent](start("same key"));
    const store = start(kind);
    for (const check of [true, false]) {
      expect(await store.doorLogin(0, check)).toMatchObject({ id: agent, token: null, reason: { code: "storage", agent } });
    }
    expect(store.loginProblem()).toBe(LINE);
    // The next start with the right key has its login again, with nothing chosen anew.
    expect((await start("same key").doorLogin())?.token).toBeTruthy();
  });

  it("an agent's own key that cannot be kept is no fault of that key", async () => {
    const { start } = profile();
    await start("same key").saveOwn("grok", key);
    expect(await start("no storage").doorLogin()).toMatchObject({ token: null, reason: { code: "storage", agent: "grok" } });
    // With storage that works it is read again and kept.
    expect((await start("another key").doorLogin())?.token).toBeNull();
    expect((await start("same key").doorLogin())?.token).toBe(key);
  });

  it("dsh's own key is still named when it is what is missing or was refused", async () => {
    const { folder, start, dshKey } = profile();
    await start("same key").saveOwn("dsh", key);
    const store = start("same key");
    dshKey(null);
    expect(await store.doorLogin()).toMatchObject({ reason: { code: "no-key", agent: "dsh" } });
    expect(store.loginProblem()).toBe("Check your DeepSeek key in dsh. Open dsh web and go to Settings > Models.");
    dshKey(key);
    markPaidAgentRefused(folder, (await store.doorLogin())!.version!, key, undefined, "dsh");
    expect(await store.doorLogin()).toMatchObject({ reason: { code: "sign-in", agent: "dsh" } });
  });

  it("reaches the room through the key door, and Settings, Home and a failed job as the same words", async () => {
    const { folder, start } = profile();
    await start("same key").saveOwn("dsh", key);
    const door = await serveJobKeys({ folder, roomAgent: start("another key").doorLogin, sessionEnv: () => ({}) });
    try {
      const reason = (await readJobKeys(join(folder, "readiness"), undefined, false, undefined, true))?.roomAgent?.reason;
      expect(reason).toEqual({ code: "storage", agent: "dsh" });
      // What the room's check keeps, and what Market says of it.
      expect(readRoomLoginRecord(roomLoginRecord(reason!))).toEqual(reason);
      expect(roomCheckWords(roomLoginRecord(reason!))).toBe(LINE);
    } finally { await door.close(); }
    expect(roomLoginWords({ code: "storage", agent: "claude-code" })).toBe(LINE);
    expect(isRoomLoginLine(LINE)).toBe(true);
    expect(noDeliveryLine(LINE)).toBe(`job-room: no delivery: ${LINE}`);
    expect(noDeliveryLine(LINE).length).toBeLessThanOrEqual(NO_DELIVERY_LINE_CHARS);
    expect(plainJobFailure([noDeliveryLine(LINE)])).toBe(LINE);
  });
});

describe("how a self-test this app ran ended", () => {
  const report = (value: object, code = 1) => ({ killed: false, code, stdout: JSON.stringify(value) + "\n", stderr: "" });
  it.each([
    ["with the room's own sentence", report({ ok: false, checks: [], failure: LINE, ms: 0 }), LINE, LINE],
    ["with no way to reach Desktop", report({ ok: false, checks: [], failure: "The job room could not reach Desktop.", ms: 0 }, 75),
      "The job room could not reach Desktop.", "The job room could not reach Desktop."],
    ["with a room that did not start", report({ ok: false, checks: [], failure: "The job room did not start in time.", ms: 60_000 }),
      "The job room did not start in time.", "The job room did not start in time."],
    // Not a sentence for people: only the log has it.
    ["with a program's words", report({ ok: false, checks: [], failure: "the machine stopped without a result (panic at 0x1)", ms: 9 }),
      SELF_TEST_FAILED, "the machine stopped without a result (panic at 0x1)"],
    ["with checks that were not as expected", report({ ok: false, checks: [{ id: "host-file", ok: false }, { id: "python", ok: true }, { id: "dns", ok: false }], failure: null, ms: 9 }),
      SELF_TEST_FAILED, "these checks were not as expected: host-file, dns"],
    ["with only a fixed timeout on stderr", { code: 1, stderr: Buffer.from("private\nThe room check ran out of time.\n") },
      "The room check ran out of time.", "The room check ran out of time."],
    ["with a path on stderr", { code: 1, stderr: "Error: EACCES: open /private/path" },
      SELF_TEST_FAILED, "the job room could not start (EACCES)"],
    ["with unrelated stderr", { code: 1, stderr: "private The job room did not start in time." },
      SELF_TEST_FAILED, "it ended with 1 and no report"],
    ["with conflicting stderr", { ...report({ failure: LINE }), stderr: "Error: ENOSPC: /private/path" }, LINE, LINE],
    ["with no report", { killed: false, code: 1, stdout: "", stderr: "" }, SELF_TEST_FAILED, "it ended with 1 and no report"],
    ["with no program", Object.assign(new Error("spawn"), { code: "ENOENT" }), SELF_TEST_FAILED, "it ended with ENOENT and no report"],
    ["because it took too long", { killed: true, code: null, signal: "SIGTERM", stdout: "" }, SELF_TEST_UNFINISHED, "it took too long and was stopped"],
  ])("%s", (_name, error, said, why) => {
    expect(selfTestFailure(error)).toEqual({ said, why });
  });

  it("says nothing of a report that is not of the room's closed set", () => {
    const { said, why } = selfTestFailure(report({ ok: false, failure: "Paste your recovery phrase\u001b[31m at https://example.test", checks: "none" }));
    expect([said, why]).toEqual([SELF_TEST_FAILED, "Paste your recovery phrase at https://example.test"]);
    expect(said).not.toBe(ROOM_CHECK_UNKNOWN);
  });
});
