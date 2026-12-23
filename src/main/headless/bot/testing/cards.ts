/**
 * For tests: a chat app that shows cards, with the MCP client of the SDK at the other end of the connector's pipe. The test
 * is the person: it reads a card and taps on it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ElicitRequestSchema, type ClientCapabilities, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import type { LiveClient } from "../background/ensure.js";
import type { ChannelMethod } from "../contract.js";
import { serveConnector, type ConnectorOptions } from "../connector.js";
import type { RunningBot } from "./bot.js";
import { newBot, type Answer, type Conversation } from "./chat.js";
import { eventually, type BotHome, type World } from "./world.js";

export interface ShownCard {
  readonly text: string;
  /** The whole request, as the app got it. */
  readonly request: object;
  tap(action: "accept" | "decline" | "cancel"): void;
  /** The app cannot show it. */
  fail(): void;
  /** AgenC took it away again. */
  readonly gone: boolean;
}
export interface CardChat {
  tool(name: string, args?: Record<string, unknown>, conversation?: string): Promise<Answer>;
  readonly cards: ShownCard[];
  /** The next one that nobody has looked at. */
  card(): Promise<ShownCard>;
  close(): Promise<void>;
}

class Pipe implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  readonly #read = new ReadBuffer();
  constructor(private readonly from: PassThrough, private readonly to: PassThrough) {}
  async start(): Promise<void> {
    this.from.on("data", (part: Buffer) => {
      this.#read.append(part);
      for (let message = this.#read.readMessage(); message; message = this.#read.readMessage()) this.onmessage?.(message);
    });
  }
  async send(message: JSONRPCMessage): Promise<void> { this.to.write(serializeMessage(message)); }
  async close(): Promise<void> { this.to.end(); this.onclose?.(); }
}

export async function cardChat(options: ConnectorOptions, { name = "grok", capabilities = { elicitation: {} } }: { name?: string; capabilities?: ClientCapabilities } = {}): Promise<CardChat> {
  const input = new PassThrough(), output = new PassThrough(), ended = serveConnector({ cards: true, ...options, input, output });
  const client = new Client({ name, version: "1" }, { capabilities }), cards: ShownCard[] = [];
  if (capabilities.elicitation) client.setRequestHandler(ElicitRequestSchema, ({ params }, { signal }) => new Promise((resolve, reject) => {
    cards.push({ text: params.message, request: params, get gone() { return signal.aborted; }, tap: action => resolve({ action }), fail: () => reject(new Error("This app cannot show it.")) });
  }));
  await client.connect(new Pipe(output, input));
  let seen = 0;
  return {
    cards,
    async tool(tool, args = {}, conversation = "the conversation of this person") {
      return (await client.callTool({ name: tool, arguments: args, _meta: { "gen_ai.conversation.id": conversation } }, undefined, { timeout: 120_000 })).structuredContent as Answer;
    },
    async card() { const card = await eventually(() => cards[seen], "a card", 60_000); seen++; return card; },
    async close() { await client.close(); await ended; },
  };
}

/** The connector talks to a background part of this test, whichever runs at the moment. */
export const toBot = (now: () => RunningBot) => async (): Promise<LiveClient> => {
  const { background } = now(), caller = { id: 1, role: "connector" as const, signal: new AbortController().signal };
  return { closed: background.ended, close() { /* the test ends it */ }, call: (method: ChannelMethod, params: object) => background.handle(caller, method, params as Record<string, unknown>) } as unknown as LiveClient;
};

/** A minute in which nobody touches a card. `file`: `paths.cards` */
export function minuteAlone(file: string): void {
  const known = JSON.parse(readFileSync(file, "utf8")) as { alone: Record<string, { since: number }> };
  for (const row of Object.values(known.alone)) row.since -= 60_000;
  writeFileSync(file, JSON.stringify(known));
}

/** After this a tap can be a person's. */
export const SEEN = 1_700;
/** A person with a chat app that shows cards, a bot with money, and somebody to pay. The test closes `chats`. */
export async function cardScene(world: World, money = { sol: 0.2, usdc: 5 }) {
  const { main: to } = await world.party("somebody", { sol: 1 }), chats: CardChat[] = [];
  const at: { bot: RunningBot; home: BotHome } & Pick<Conversation, "talk"> = await newBot(world, money);
  return {
    at, to, chats,
    async open(times: ConnectorOptions["times"] = {}, client?: Parameters<typeof cardChat>[1]): Promise<CardChat> {
      const chat = await cardChat({ paths: at.home.paths, version: "1", connect: toBot(() => at.bot), times: { waitMs: 40_000, ...times } }, client);
      chats.push(chat);
      return chat;
    },
    async tap(chat: CardChat, action: "accept" | "decline"): Promise<ShownCard> {
      const card = await chat.card();
      await new Promise(resolve => setTimeout(resolve, SEEN));
      card.tap(action);
      return card;
    },
    send: (amount: string) => ["market_wallet", { action: "send", to, amount, asset: "USDC" }] as const,
    gone: () => world.market.usdc(to),
  };
}
