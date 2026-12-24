// An answer that never came is told from a refusal by its words. The socket client of this app and one of an earlier
// version say them differently, and the wallet's own refusals begin with "Market" as well.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { walletWords } from "./walletWaits.js";

const client = readFileSync(join(import.meta.dirname, "../../vendor/agenc-wallet/socket-client.ts"), "utf8");

describe("whether the wallet itself said why", () => {
  it("knows every sentence that the client of this app has for an answer that never came", () => {
    const said = [...client.matchAll(/(?:shutdown\(|"NETWORK",\s*|NOT_PROVED = )(["`])([^"`]+ [^"`]+)\1/g)].map(match => match[2]!.replace("${error.message}", "connect ECONNREFUSED"));
    expect(said).toEqual([
      "Something else answered in Market's place. Nothing was sent to it.", "Market did not answer.", "Market is not connected.",
      "Market cannot be reached (connect ECONNREFUSED).", "Market closed the connection.",
    ]);
    for (const message of said) expect(walletWords({ code: "NETWORK", message }), message).toBe(false);
  });

  it("knows the same sentences as a version before says them", () => {
    for (const message of [
      "The wallet service did not prove it is your wallet, so no credential was sent.", "The wallet service did not answer.", "The wallet service is not connected.",
      "The wallet service is not reachable (connect ECONNREFUSED).", "The wallet service closed the connection.", "The request was cancelled.",
    ]) expect(walletWords({ code: "NETWORK", message }), message).toBe(false);
  });

  it("keeps a refusal of the wallet as its words, in both spellings", () => {
    for (const message of [
      "Market could not confirm this step.", "The wallet could not confirm the operation.", "Your balances could not be verified. Try again.", "The wallet balances could not be verified. Try again.",
      "Market could not verify your main balance.", "Market did not accept that credential.", "Market cannot send files with a delivery here.", "Market has stopped.",
      "The network was too busy to place the order. Nothing was spent.",
    ]) expect(walletWords({ code: "NETWORK", message }), message).toBe(true);
    // Whatever broke inside is no refusal, and neither is silence.
    expect(walletWords({ code: "INTERNAL", message: "Something went wrong inside Market. Nothing was changed by this request." })).toBe(false);
    expect(walletWords({ code: "NETWORK", message: " " })).toBe(false);
  });
});
