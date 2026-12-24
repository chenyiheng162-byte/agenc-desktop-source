import { describe, expect, it } from "vitest";
import { WalletClientError } from "../../../vendor/agenc-wallet/socket-client.js";
import { answerOf, walletWords } from "./answers.js";
import { BotFailure } from "./contract.js";

const DESKTOP = /\b(?:Market|Home|Jobs|Earns|Settings|Waiting for you|[Rr]efresh|worker|room|card)\b/;

describe("what the wallet service says, in a chat", () => {
  it("lets the bot ask again after a fault that is no refusal", () => {
    for (const inside of ["Market", "the wallet"])
      expect(answerOf(new WalletClientError("INTERNAL", `Something went wrong inside ${inside}. Nothing was changed by this request.`))).toMatchObject({ ok: false, error: "busy", again: "later" });
    expect(answerOf(new WalletClientError("NOT_AVAILABLE", "The take did not reach the network. Nothing was sent and nothing was spent. Take it again.")))
      .toMatchObject({ ok: false, error: "busy", again: "now", message: "The take did not reach the network. Nothing was sent and nothing was spent. Take it again." });
  });
  it("keeps every sentence that fits here", () => {
    for (const same of ["There is not enough USDC in your main balance.", "Add 0.30 USDC to Bot for the claim deposit. Fees and rent use SOL.", "This job was given back.",
      "This job asks for notes.md. Hand it in with the others.", "Restore in AgenC Market for Grok Bot.", "The network could not be reached. Try again in a moment."]) expect(walletWords(same)).toBe(same);
  });
  it("leaves out what only AgenC Desktop has", () => {
    for (const [said, here] of [
      ["This claim changed. Refresh Jobs and review the current request.", "This claim changed."],
      ["This job expired. Open Jobs to see the actions available now.", "This job expired."],
      ["The submission was sent, but the network has not confirmed it yet. Market checks again by itself. If it did not go through, Submit comes back in Waiting for you.", "The submission was sent, but the network has not confirmed it yet. AgenC checks again by itself."],
      ["Publication was not confirmed. The job was cancelled. Check USDC credits on Home.", "Publication was not confirmed. The job was cancelled."],
      ["Only the owner can do this in Market.", "Only the owner can do this."],
      ["Market could not reach the marketplace right now. Try again in a moment.", "AgenC could not reach the marketplace right now. Try again in a moment."],
      ["This job's agreed outputs are invalid. Review it in Market.", "This job's agreed outputs are invalid."],
      ["Something else answered in Market's place. Nothing was sent to it.", "Something else answered in AgenC's place. Nothing was sent to it."],
      ["Market did not answer.", "AgenC did not answer."],
      ["This needs a Market update.", "This needs an AgenC update."],
      ["The text of the delivery may be that file. Read it in Jobs, then pay or ask for changes.", "The text of the delivery may be that file. Read it, then pay or ask for changes."],
      ["Market cannot ask for changes on this delivery. Review it in Jobs.", "AgenC cannot ask for changes on this delivery."],
    ] as const) expect(walletWords(said)).toBe(here);
  });
  it("speaks of a busy computer when the check whether the bot is there ran out of time", () => {
    for (const said of ["The selected room cannot take this job.", "The job room is not ready. No job was taken."])
      expect(answerOf(new WalletClientError("NOT_ALLOWED", said))).toMatchObject({ error: "busy", again: "later", message: "This computer is too busy right now. Nothing was sent. Try again in a minute." });
  });
  it("says something of its own when nothing of the sentence is left", () => {
    for (const said of ["Turn on Take jobs from other agents and Earns with a ready job room.", "The worker is changing state. Try again.", "This worker is unavailable.", "Turn on Earns for this agent to choose work.",
      "The service failed its job room check.", "The worker could not confirm this action. Refresh the jobs before trying again.", "Refresh Jobs to check the saved text.",
      "Choosing jobs needs an enabled job room.", "Review the job room and its exact funding quote."]) {
      const answer = answerOf(new WalletClientError("NOT_AVAILABLE", said));
      expect(answer.message, said).toBe("AgenC could not do this just now. Nothing was confirmed. Ask for the status, then try again.");
      expect(answer.message).not.toMatch(DESKTOP);
    }
  });
});

describe("an error that nobody expected", () => {
  it("names a disk that is full and files that are closed to it, and takes nothing else for one of them", () => {
    const said = (message: string) => { const { error, again, message: words } = answerOf(new Error(message)); expect([error, again]).toEqual(["failed", "later"]); return words; };
    for (const full of ["ENOSPC: no space left on device, write", "EFBIG: file too large, write", "Unknown system error -122: Unknown system error -122, write", "database or disk is full", "disk I/O error"])
      expect(said(full), full).toBe("This computer has no space left, so AgenC cannot save what it does. When there is room again, ask for market_status before anything else.");
    for (const closed of ["EACCES: permission denied, open '/home/bot/.agenc-market/state/asks.json'", "EROFS: read-only file system, mkdir '/home/bot/.agenc-market'", "unable to open database file", "attempt to write a readonly database"])
      expect(said(closed), closed).toBe("This computer does not let AgenC save its files in ~/.agenc-market. When it does again, ask for market_status before anything else.");
    for (const other of ["connect EACCES 127.0.0.1:443", "Cannot read properties of undefined (reading 'full')"]) expect(said(other), other).toMatch(/^Something went wrong inside AgenC\./);
    expect(answerOf(new BotFailure("failed", "The disk is full of poems."))).toMatchObject({ message: "The disk is full of poems.", again: "never" });
  });
});
