import { expect, it } from "vitest";
import { shortSol, sol, solRead, sumWords, usdc, words, worth } from "./money.js";

it("tells SOL with four decimals at most, never more than there is and never nothing where there is something", () => {
  for (const [lamports, said] of [["86049677", "0.086 SOL"], ["278317000", "0.2783 SOL"], ["299999999", "0.2999 SOL"], ["1500090000", "1.5 SOL"], ["12000000001", "12 SOL"], ["50000000", "0.05 SOL"],
    ["100000", "0.0001 SOL"], ["99999", "less than 0.0001 SOL"], ["1", "less than 0.0001 SOL"], ["0", "0 SOL"], ["1000000000", "1 SOL"]] as const)
    expect(shortSol(words(sol(lamports))), lamports).toBe(said);
  // Every other word of a sentence stays, and a USDC has its cents.
  expect(shortSol(`It cost ${sumWords([usdc("2000000"), sol("2104280")])}, the SOL for the network.`)).toBe("It cost 2.00 USDC and 0.0021 SOL, the SOL for the network.");
  expect(shortSol("0.123456 USDC and version 1.23456")).toBe("0.123456 USDC and version 1.23456");
});

it("puts the dollars beside it where the price is known", () => {
  const money = (usdCents: number | null) => ({ lamports: "86049677", usdCents });
  expect([worth(money(1118.97)), worth(money(0.4)), worth(money(null)), worth(money(1))]).toEqual(["$11.18", undefined, undefined, "$0.01"]);
  expect(solRead({ sol: "0.086049677 SOL", solWorth: "$11.18" })).toBe("0.086 SOL (about $11.18)");
  expect(solRead({ sol: "0.086049677 SOL" })).toBe("0.086 SOL");
});
