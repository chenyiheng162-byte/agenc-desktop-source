import { expect, it } from "vitest";
import { balanceQuestion } from "./publicBalance.js";

const now = new Date("2026-12-21T19:03:48Z");
it("keeps all SOL and USDC decimals in a worker-only question", () => {
  const result = balanceQuestion({ lamports: 13521508n, token: { units: 5050000n, frozen: false } }, now);
  expect(result.heading).toBe("Worker wallet · 5.05 USDC · 0.013521508 SOL");
  expect(result.checkedAt).toEqual(now.toISOString());
  expect(result.options.map(x => x.label)).toEqual(["USDC details", "SOL for fees"]);
  expect(balanceQuestion({ lamports: 1n, token: { units: 1n, frozen: false } }, now).heading)
    .toContain("0.000001 USDC · 0.000000001 SOL");
});
it("distinguishes no token account, an empty account and frozen funds", () => {
  expect(balanceQuestion({ lamports: 0n, token: null }, now).heading).toContain("No USDC account");
  expect(balanceQuestion({ lamports: 0n, token: { units: 0n, frozen: false } }, now).heading).toContain("0.00 USDC");
  expect(balanceQuestion({ lamports: 0n, token: { units: 1000000n, frozen: true } }, now).heading).toContain("1.00 USDC frozen");
});
it("does not turn a failed or invalid read into a balance", () => {
  for (const n of [-1n, 2n ** 64n, undefined as unknown as bigint]) {
    expect(() => balanceQuestion({ lamports: n, token: null }, now)).toThrow();
    expect(() => balanceQuestion({ lamports: 0n, token: { units: n, frozen: false } }, now)).toThrow();
  }
});
