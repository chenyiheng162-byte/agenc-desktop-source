/**
 * The background part, as the owner's screen uses it. A question may be asked
 * again after a lost connection. An order is sent once: when its answer is
 * lost, the caller looks up what became of it.
 */
import type { MethodParams, MethodResult, WalletMethod } from "../../../../vendor/agenc-wallet/protocol.js";
import { BotFailure, type BotClient, type ChannelMethod, type ChannelMethods } from "../contract.js";

/** It was sent, and nobody said what became of it. */
export class LostAnswer extends Error {
  constructor(readonly why: unknown) {
    super("The answer was lost.");
    this.name = "LostAnswer";
  }
}

const READ_MS = 20_000;
/**
 * Exact figures are up to 30 reads of the chain, and the wallet service makes about 1.5 a second: 17 seconds for a job
 * on a quiet computer, more right after a sleep. Asked anew before they are there, they would never come.
 */
const FIGURES_MS = 90_000;
/** A no as well: it takes back what the wallet service has prepared for the yes. */
const takesLong = (method: ChannelMethod, params: unknown): boolean =>
  method === "asks.quote" || method === "asks.decline" || (method === "owner.read" && /quote$/i.test(String((params as { method?: unknown }).method)));
/** A yes waits for the network to confirm it, and on a busy network for a free moment before that. */
const ORDER_MS = 180_000;
/** The background part may have to start first, on a computer that just woke up. */
const PATIENCE_MS = 45_000;

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class Talk {
  #client: Promise<BotClient> | null = null;
  constructor(private readonly connect: () => Promise<BotClient>, private readonly patience = PATIENCE_MS) {}

  #open(): Promise<BotClient> {
    if (this.#client !== null) return this.#client;
    const client = this.#client = this.connect();
    // One that failed is not kept. The next question finds out anew whether anybody is there.
    client.catch(() => { if (this.#client === client) this.#client = null; });
    return client;
  }

  #drop(): void {
    void this.#client?.then((client) => client.close(), () => undefined);
    this.#client = null;
  }

  /** Ask something that changes nothing, or that counts once however often it is said. Waits while the background part starts. */
  async ask<M extends ChannelMethod>(method: M, params: ChannelMethods[M]["params"]): Promise<ChannelMethods[M]["result"]> {
    const until = Date.now() + this.patience, timeoutMs = takesLong(method, params) ? FIGURES_MS : READ_MS;
    for (let pause = 250; ; pause = Math.min(pause * 2, 3_000)) {
      try {
        return await (await this.#open()).call(method, params, { timeoutMs });
      } catch (error) {
        // It is starting, it stopped in the middle, or the answer took too long. Any other word is an answer.
        if (error instanceof BotFailure && error.error !== "starting" && error.error !== "unknown_outcome") throw error;
        if (Date.now() + pause > until) throw error;
        this.#drop();
        await later(pause);
      }
    }
  }

  /** Ask the wallet service itself, for something it tells without the passphrase. */
  async read<M extends WalletMethod>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
    return await this.ask("owner.read", { method, params }) as MethodResult<M>;
  }

  /** Send an order, once. */
  async order<M extends ChannelMethod>(method: M, params: ChannelMethods[M]["params"]): Promise<ChannelMethods[M]["result"]> {
    // Whether anybody is there is found out before, with a question that can be repeated.
    await this.ask("owner.state", {});
    const client = await this.#open();
    try {
      return await client.call(method, params, { timeoutMs: ORDER_MS });
    } catch (error) {
      // "starting" is also the word for a connection that ended while the order was on its way.
      if (error instanceof BotFailure && error.error !== "unknown_outcome" && error.error !== "starting") throw error;
      this.#drop();
      throw new LostAnswer(error);
    }
  }

  /** A line of its own, for questions nobody waits for: when one of them gets no answer, the line of the pages stays. */
  apart(): Talk {
    return new Talk(this.connect, this.patience);
  }

  close(): void {
    this.#drop();
  }
}
