import { describe, expect, it } from "vitest";
import type { BotStatus } from "../contract.js";
import { TO_DECIDE } from "../words.js";
import { NOT_SET_UP, statusWords } from "./module.js";

const at = Date.UTC(2026, 11, 22, 14, 5);
const status = (more: Partial<BotStatus> = {}): BotStatus => ({
  version: "1", setup: true, ready: true, offline: false, network: "mainnet", limits: { limits: null, state: "off", endedBy: null, left: null },
  purse: { known: true, usdc: "3.00 USDC", sol: "0.1 SOL", heldUsdc: "0.00 USDC", heldSol: "0.00 SOL" }, jobs: [], orders: [], services: [], asks: [], paid: [], deposits: [],
  backup: { file: "/b/a.agencbackup", madeAt: 1, safe: true, older: false }, screen: false, ...more,
});

describe("the status in words", () => {
  it("answers whether money came or went, for the last three payments", () => {
    const paid = [1, 2, 3, 4].map(n => ({ way: n % 2 ? "received" as const : "sent" as const, title: `Job ${n}`, amount: `${n}.00 USDC`, at: at - n * 60_000 }));
    const lines = statusWords(status({ paid })).split("\n").filter(line => line.startsWith("Payment"));
    expect(lines).toEqual(['Payment received: 1.00 USDC for "Job 1", Dec 22, 14:04 UTC.', 'Payment sent: 2.00 USDC for "Job 2", Dec 22, 14:03 UTC.', 'Payment received: 3.00 USDC for "Job 3", Dec 22, 14:02 UTC.']);
  });
  it("says what is out for jobs beside what is held for orders", () => {
    expect(statusWords(status({ deposits: [{ asset: "USDC", units: "4000000" }] }))).toMatch(/Held for orders: 0\.00 USDC and 0\.00 SOL\..*\nDeposits out for jobs in hand: 4\.00 USDC\./);
    expect(statusWords(status())).not.toContain("Deposits");
  });
  it("puts what waits for the owner and the backup before every list, so that a cut never takes them", () => {
    const title = "A very long title of a job that goes on and on and on", many = Array.from({ length: 9 }, (_, i) => i);
    const text = statusWords(status({
      asks: many.map(i => ({ id: `ask-${i}`, kind: "claim" as const, title, until: at })), backup: { file: "/b/" + "x".repeat(200), madeAt: 1, safe: false, older: false },
      jobs: many.map(i => ({ job: `job-${i}`, title, state: "in work", deliverBy: null, pay: "" })), orders: many.map(i => ({ order: `o${i}`, title, state: TO_DECIDE, price: "", until: null })),
      services: many.map(i => ({ service: `s${i}`, name: title, state: "live", price: "", text: "", waits: true })), paid: many.map(() => ({ way: "received" as const, title, amount: "1.00 USDC", at })),
    }));
    const order = ["9 requests wait for a yes", "The bot's wallet has", "The backup is not safe", "No limits are set", "Payment received"].map(part => text.indexOf(part));
    expect(order.every((place, i) => place >= 0 && (i === 0 || place > order[i - 1]!))).toBe(true);
    expect(text.length).toBeLessThanOrEqual(2_000);
  });
  it("tells a wallet that is not there from one that is", () => {
    expect(statusWords(status({ setup: false }))).toBe(NOT_SET_UP);
    expect(statusWords(status({ backup: null }))).toContain("It is made on the page Backup of the AgenC screen.");
  });
});
