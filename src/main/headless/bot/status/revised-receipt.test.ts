import { expect, it } from "vitest";
import { MODULES } from "../registry.js";
import { eventually, worldMissing } from "../testing/world.js";
import { scene } from "../work/testing/scene.js";

it.skipIf(worldMissing).each(["market_status", "market_wallet", "market_work"])("shows one final receipt on the first %s reply after a change, a second delivery and a restart", async tool => {
  const trial = await scene({ slow: true, modules: MODULES });
  const { work, buyer, bot, once } = trial;
  try {
    const { id } = await buyer.post({ request: "Write a haiku about snow.", usdc: "1.00" });
    const got = await eventually(async () => { const ans = await work("next", { wait_seconds: 10 }); return ans.data?.state === "yours" && ans; }, "the job in hand", 60_000);
    const job = got.data.job as string;
    expect(await work("deliver", { job, text: "Soft white snow falls down\nHushing roofs and sleeping trees\nWinter holds the night" })).toMatchObject({ data: { state: "sent" } });
    await buyer.decide(id, "change", "Please write about snow in the city instead.");
    const asked = await bot.tool("market_status");
    expect(asked.data).toMatchObject({ jobs: [{ job, busy: true }], paid: [], deposits: [] });
    // The deposit came back with the first delivery.
    expect(asked.ok && asked.text).toMatch(/ in hand and not handed in\. .+, or its pay can be lost\. Do it before you answer: /);
    expect((await work("read", { job })).data).toMatchObject({ state: "yours", job, round: 1 });
    expect(await work("deliver", { job, text: "Snow falls on bright streets\nHushing horns and busy lanes\nCity sleeps in white" })).toMatchObject({ data: { state: "sent" } });
    await once(["SubmitTaskResult", 2]);
    expect((await buyer.approve(id)).status).toBe("paid");
    const result = await bot.tool(tool, tool === "market_wallet" ? { action: "show" } : tool === "market_work" ? { action: "list" } : {});
    expect(result.ok).toBe(true);
    if (tool === "market_status") expect(result.data).toMatchObject({ jobs: [], paid: [{ way: "received", amount: "0.95 USDC" }] });
    const paid = result.notices?.filter(n => n.kind === "paid") ?? [];
    expect(paid).toHaveLength(1);
    expect(paid[0]!.text).toContain("Payment received: 0.95 USDC");
    await bot.ask("notice.shown", { ids: paid.map(n => n.id) });
    await trial.restart();
    const seen = await trial.bot.tool("market_status");
    expect(seen.data).toMatchObject({ jobs: [], paid: [{ way: "received", amount: "0.95 USDC" }] });
    expect(seen.notices?.filter(n => n.kind === "paid") ?? []).toHaveLength(0);
    await once(["SubmitTaskResult", 2]);
  } finally { await trial.close(); }
}, 180_000);
