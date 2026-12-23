import { describe, expect, it } from "vitest";
import { canSaveSetup, readSetupRow, savedSetupRow, UNREAD_SETUP_ROW } from "../src/renderer/src/worktreeSetupRow.js";

describe("the setup script's row in Settings", () => {
  it("offers Save for another path only", () => {
    const first = readSetupRow(UNREAD_SETUP_ROW, { script: "setup.sh" });
    expect(first).toEqual({ saved: "setup.sh", draft: "setup.sh" });
    expect([UNREAD_SETUP_ROW, first, { ...first, draft: " setup.sh " }, { ...first, draft: "" }, { ...first, draft: "other.sh" }].map(canSaveSetup))
      .toEqual([false, false, false, true, true]);
    expect(canSaveSetup(savedSetupRow({ script: "other.sh" }))).toBe(false);
  });

  it("keeps a path the person typed and did not save, over a refresh", () => {
    const typed = { ...readSetupRow(UNREAD_SETUP_ROW, { script: "setup.sh" }), draft: "scripts/other.sh" };
    expect(readSetupRow(typed, { script: "setup.sh" })).toEqual({ saved: "setup.sh", draft: "scripts/other.sh" });
    // Also one they emptied, to save no script at all.
    expect(readSetupRow({ ...typed, draft: "" }, { script: "setup.sh" }).draft).toBe("");
  });

  it("shows a script saved elsewhere meanwhile when nothing was typed", () => {
    expect(readSetupRow(readSetupRow(UNREAD_SETUP_ROW, { script: null }), { script: "new.sh" })).toEqual({ saved: "new.sh", draft: "new.sh" });
  });
});
