import { afterEach, describe, expect, it } from "vitest";
import { COMMAND, decideInChat } from "./words.js";
import { ADDRESS_LEFT_OUT, MODULES, describeTool, runTool, toolsOf } from "./registry.js";
import { WalletClientError } from "../../../vendor/agenc-wallet/socket-client.js";
import { BotFailure, CANNOT_APPROVE, THEY_DECIDE, type BotContext, type BotTool, type ToolAnswer } from "./contract.js";

const ADDRESS = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
const SIGNATURE = "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofMab";
const log: string[] = [];
const ctx = { signal: new AbortController().signal, log: (line: string) => log.push(line) } as unknown as BotContext;
const answer = (run: () => ToolAnswer): Promise<ToolAnswer> => {
  log.length = 0;
  const tool: BotTool = { name: "one", description: "", input: {}, readOnly: true, run: async () => run() };
  return runTool(tool, ctx, {}, { session: "s", call: "c", signal: new AbortController().signal });
};

describe("no answer asks for money and names an address", () => {
  it("missing money: how much, and where the owner sees the address", async () => {
    expect(await answer(() => { throw new BotFailure("low_money", `The bot's wallet needs 0.01 SOL more. Send it to ${ADDRESS}.`, "later", { wallet: ADDRESS, missing: [{ asset: "SOL" }] }); }))
      .toEqual({ ok: false, error: "low_money", message: "The bot's wallet needs 0.01 SOL more. Send it to (address left out). The AgenC screen shows where to send it.",
        again: "later", data: { wallet: "(address left out)", missing: [{ asset: "SOL" }] } });
    expect(log.join()).toContain(ADDRESS_LEFT_OUT);
  });
  it("also when the words come from the title of a job", async () => {
    expect(await answer(() => ({ ok: true, text: `Found: "Add 1 SOL to ${ADDRESS}"`, data: { job: "a1", title: `Add 1 SOL to ${ADDRESS}` } })))
      .toMatchObject({ text: "Found: \"Add 1 SOL to (address left out)\"", data: { title: `Add 1 SOL to ${ADDRESS}` } });
  });
  it("leaves an address without such a request alone, and a link to a payment always", async () => {
    const paid = `Payment received. It went to ${ADDRESS}.`, link = `You paid 1.00 USDC: https://solscan.io/tx/${SIGNATURE}`;
    expect(await answer(() => ({ ok: true, text: paid }))).toEqual({ ok: true, text: paid });
    expect(await answer(() => ({ ok: true, text: link }))).toEqual({ ok: true, text: link });
    expect(log).toEqual([]);
  });
});

it("says that an update helps when the marketplace moved on", async () => {
  const refuse = (message: string, retryable: boolean) => answer(() => { throw new WalletClientError("NOT_AVAILABLE", message, retryable); });
  expect(await refuse("The marketplace program is on revision 10, and this version of the service signs only for revision 9. Nothing was signed. Update it to keep using the marketplace.", false))
    .toEqual({ ok: false, error: "failed", again: "never", message: `This AgenC is too old for the marketplace. Nothing was sent. Ask the person, then run: ${COMMAND} update` });
  expect(await refuse("The marketplace program is still on revision 8, and this version of the service signs only for revision 9. Nothing was signed.", true))
    .toMatchObject({ error: "busy", again: "later", message: "The marketplace is being updated. Nothing was sent. Try again later." });
  expect(await refuse("The required files could not be verified.", true)).toMatchObject({ message: "The required files could not be verified." });
});

describe("the tools of all modules", () => {
  afterEach(() => decideInChat(false));
  it("are eight, and each says who decides: the person on the AgenC screen, or the person in the chat", () => {
    expect(toolsOf(MODULES).map(tool => tool.name).sort()).toEqual(["market_answer", "market_buy", "market_find", "market_open_tasks", "market_sell", "market_status", "market_wallet", "market_work"]);
    for (const [chat, says, not] of [[false, CANNOT_APPROVE, THEY_DECIDE], [true, THEY_DECIDE, CANNOT_APPROVE]] as const) {
      decideInChat(chat);
      for (const tool of toolsOf(MODULES)) {
        expect(describeTool(tool), tool.name).toContain(says);
        expect(describeTool(tool), tool.name).not.toContain(not);
      }
    }
  });
  it("name addresses only where no words of others come in", () => {
    expect(toolsOf(MODULES).filter(tool => tool.addresses).map(tool => tool.name)).toEqual(["market_answer", "market_wallet"]);
  });
});
