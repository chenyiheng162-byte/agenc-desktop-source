import { afterEach, describe, expect, it, vi } from "vitest";
import type { Chat, PageEvent } from "../../shared/web.js";
import { BotError, type BotClient } from "./botClient.js";
import { BotSession } from "./botSession.js";
import { botTerminal } from "./botTerminal.js";

/** A bot that answers when the test says so, and stops as the clients do. */
function fakeBot() {
  const answers: ((text: string) => void)[] = [];
  const open = (): BotClient => ({
    close() {},
    ask: (_chat, _text, signal) => new Promise((resolve, reject) => {
      answers.push(resolve);
      signal.addEventListener("abort", () => reject(new BotError("The turn was cancelled.")), { once: true });
    }),
  });
  return { answers, open };
}
const settled = () => new Promise(resolve => setImmediate(resolve));

afterEach(() => { vi.useRealTimers(); });

describe("a bot chat in the browser", () => {
  async function page() {
    const { answers, open } = fakeBot();
    const events: PageEvent[] = [];
    const session = new BotSession({ selection: { agent: "host" }, open }, "/fixture", event => events.push(event), () => false);
    const model = { provider: "host", model: "Connected bot" };
    const create = async () => (await session.call({ name: "create", input: model }) as Chat).id;
    const send = (id: string, text = "Hi") => session.call({ name: "send", input: { id, text } });
    const ends = () => events.filter(event => event.kind === "finished");
    return { session, answers, create, send, ends };
  }

  it("says that a stopped reply ends the chat, and says it again instead of failing the next message", async () => {
    const { session, create, send, ends } = await page();
    const id = await create();
    await send(id);
    await session.call({ name: "stop", input: { id } });
    await settled();
    expect(ends()).toEqual([{ kind: "finished", code: 130, reason: "Stopped. Start a new chat to continue." }]);
    await expect(send(id)).resolves.toBeNull();
    expect(ends().at(-1)).toEqual({ kind: "finished", code: 1, reason: "This chat has ended. Start a new chat." });
  });

  it("says it for a chat left for another one, and leaves that other one going", async () => {
    const { answers, create, send, ends } = await page();
    const [left, next] = [await create(), await create()];
    for (const id of [left, next]) {
      await send(id);
      answers.at(-1)!("Hello");
      await settled();
    }
    await send(left);
    expect(ends().at(-1)).toMatchObject({ code: 1, reason: "This chat has ended. Start a new chat." });
    await send(next);
    answers.at(-1)!("Hello again");
    await settled();
    expect(ends().at(-1)).toEqual({ kind: "finished", code: 0 });
    expect(answers).toHaveLength(3);
  });
});

describe("a bot chat in the terminal", () => {
  it("says that the time ran out, not that somebody cancelled", async () => {
    vi.useFakeTimers();
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    const done = botTerminal(fakeBot().open, "Hi");
    await vi.advanceTimersByTimeAsync(180_000);
    expect(await done).toBe(1);
    expect(said.mock.calls).toEqual([["The agent did not answer within three minutes."]]);
  });
});
