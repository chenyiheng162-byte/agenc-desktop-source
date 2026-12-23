/** AgenC's own connection answers about one and a half requests a second. No answer may come too late, and nothing may be asked for twice. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { worldMissing } from "../testing/world.js";
import { scene, type Scene } from "./testing/scene.js";

let at: Scene | undefined;
afterEach(async () => { await at?.world.market.pace(0); await at?.close(); at = undefined; }, 60_000);

describe.skipIf(worldMissing)("on a small connection", () => {
  it("answers every call in time, and takes, does and hands in a job with few requests", async () => {
    const { world, buyer, work, once } = at = await scene({ slow: true });
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await new Promise(resolve => setTimeout(resolve, 1_500));
    await world.market.calls();
    await world.market.pace(667);
    const said: string[] = [];
    const call = async (action: string, more: object = {}) => {
      const from = performance.now();
      const answer = await work(action, more);
      const calls = await world.market.calls();
      said.push(`${action}: ${Math.round((performance.now() - from) / 1000)} s, ${answer.ok ? answer.data.state : answer.error}, ${calls.reduce((sum, [, times]) => sum + times, 0)} calls ${JSON.stringify(calls)}`);
      expect(performance.now() - from, said.join("\n")).toBeLessThan(48_000);
      expect(answer.ok, said.join("\n")).toBe(true);
      return answer;
    };
    let got = await call("next", { wait_seconds: 20 });
    for (let i = 0; i < 4 && got.data.state !== "yours"; i++) got = await call("next");
    expect(got.data.state, said.join("\n")).toBe("yours");
    let sent = await call("deliver", { job: got.data.job, text: "The tern." });
    for (let i = 0; i < 4 && sent.data.state !== "sent"; i++) sent = await call("read", { job: got.data.job });
    console.log(said.join("\n"));
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
  }, 300_000);

  it("keeps a named job on slow replies, with another eligible job open", async () => {
    const { world, buyer, work, once } = at = await scene({ slow: true });
    await buyer.post({ request: "Name a mountain.", usdc: "1.00" });
    const target = await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await new Promise(resolve => setTimeout(resolve, 1_500));
    await world.market.calls();
    await world.market.pace(667);
    const said: string[] = [];
    const call = async (action: string, more: object = {}) => {
      const from = performance.now();
      const answer = await work(action, more);
      const calls = await world.market.calls();
      said.push(`${action}: ${Math.round((performance.now() - from) / 1000)} s, ${answer.ok ? answer.data.state : answer.error}, ${calls.reduce((sum, [, times]) => sum + times, 0)} calls ${JSON.stringify(calls)}`);
      expect(performance.now() - from, said.join("\n")).toBeLessThan(48_000);
      expect(answer.ok, said.join("\n")).toBe(true);
      return answer;
    };
    const args = { task: "Take this job: https://agenc.ag/tasks/" + target.task };
    let got = await call("take", args);
    for (let i = 0; i < 4 && got.data.state !== "yours"; i++) {
      expect(got.data.task).toBe(target.task);
      expect(got.ok && got.text).toContain("action take");
      expect(got.ok && got.text).not.toContain("action next");
      got = await call("take", args);
    }
    expect(got.data.text).toBe("Name one bird of the coast.");
    expect(got.data.state, said.join("\n")).toBe("yours");
    let sent = await call("deliver", { job: got.data.job, text: "The tern." });
    for (let i = 0; i < 4 && sent.data.state === "sending"; i++) {
      expect(sent.ok && sent.text).not.toContain("action next");
      sent = await call("read", { job: got.data.job });
    }
    expect(["sent", "with the buyer"]).toContain(sent.data.state);
    console.log(said.join("\n"));
    await once(["ClaimTaskWithJobSpec", 1], ["SubmitTaskResult", 1]);
  }, 300_000);

  it("goes on with the list of the call before, when the list alone took up its time", async () => {
    const { world, buyer, bot, work, once } = at = await scene({ slow: true });
    await buyer.post({ request: "Name one bird of the coast.", usdc: "1.00" });
    await new Promise(resolve => setTimeout(resolve, 1_500));
    const { wallet } = bot.ctx, call = wallet.call.bind(wallet) as (method: string, params: object) => Promise<unknown>;
    let lists = 0, refuse = 1;
    const slow = vi.spyOn(wallet, "call").mockImplementation((async (method: string, params: object) => {
      // The exact look after the list gets no answer once. That costs the list nothing.
      if (method === "work.quote" && refuse-- > 0) throw new WalletClientError("NETWORK", "The network could not be reached. Try again in a moment.");
      const answer = await call(method, params);
      if (method === "work.list" && "facts" in params) { lists++; await new Promise(resolve => setTimeout(resolve, 26_000)); }
      return answer;
    }) as unknown as typeof wallet.call);
    try {
      expect(await work("next", { wait_seconds: 30 })).toMatchObject({ ok: true, data: { state: "looking" } });
      let got = await work("next", { wait_seconds: 34 });
      for (let i = 0; i < 2 && got.data.state !== "yours"; i++) got = await work("next", { wait_seconds: 34 });
      expect(got.data).toMatchObject({ state: "yours", text: "Name one bird of the coast." });
      expect([lists, refuse < 0]).toEqual([1, true]);
      // A list that was used up is not used again: the next job needs a new one.
      expect((await work("deliver", { job: got.data.job, text: "The tern." })).ok).toBe(true);
      await buyer.post({ request: "Name a mountain.", usdc: "1.00" });
      await new Promise(resolve => setTimeout(resolve, 1_500));
      await work("next", { wait_seconds: 0 });
      expect(lists).toBe(2);
    } finally { slow.mockRestore(); }
    await once(["SubmitTaskResult", 1]);
    expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBeLessThanOrEqual(2);
  }, 300_000);
});
