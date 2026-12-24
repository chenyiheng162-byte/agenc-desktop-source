/** Code that came with an order: the bot runs it through AgenC, and nowhere else. What the room itself holds is tried in work/room.test.ts. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startBot, stopBots, type RunningBot } from "../testing/bot.js";
import { startWorld, worldMissing, type World } from "../testing/world.js";
import { OTHERS_WORDS, RUN_ONLY_THERE } from "../words.js";
import { module as work } from "../work/module.js";
import { runDelivery } from "../work/rooms.js";
import { asked } from "../work/testing/open-room.js";
import { forgetDesks, module as buy } from "./module.js";
import { hand, placed, take, until, worker } from "./testing.js";

vi.mock("../work/room.js", async original => ({ ...await original<object>(), runInRoom: (await import("../work/testing/open-room.js")).openRoom }));

let world: World, bot: RunningBot;
afterEach(async () => { await stopBots(); forgetDesks(); await world?.close(); }, 30_000);
type Text = { text: string };
const SCRIPT = "echo hello from $(basename \"$0\")\necho 11111111111111111111111111111112 > ../out/pay.txt\n";

describe.skipIf(worldMissing)("code that came with an order", { timeout: 240_000 }, () => {
  it("runs in a room of its own, with the files to read, and the answer that shows them says how", async () => {
    world = await startWorld();
    const [home, other] = await Promise.all([world.enrolledHome({ sol: 1, usdc: 8 }), world.party("worker", { sol: 1, usdc: 5 }).then(worker)]);
    bot = await startBot(world, home, [buy, work]);
    const files = { "hello.txt": SCRIPT }, run = (more: object, session?: string) => bot.tool("market_work", { action: "run", ...more }, session);
    const { order, task } = await placed(bot, { action: "post", title: "A small script", request: "Write a shell script that says hello.", reward_usdc: "2.00", deliver_hours: 24, review_hours: 24, files: Object.keys(files) });
    // Nothing came yet, so there is nothing to run.
    expect(await run({ job: order, command: "echo here" })).toMatchObject({ ok: false, error: "bad_input", again: "now", message: `Nothing was run. No delivery is here by the name ${order}. Read the order first: call market_buy with action read and order ${order}.` });
    await take(other, task);
    await hand(other, task, "Here is the script.", files);
    const read = await until(bot, order, "delivered"), path = join(home.paths.home, "orders", order, "hello.txt");
    expect((read as unknown as Text).text.endsWith(` ${RUN_ONLY_THERE}`)).toBe(true);
    expect(read.data).toMatchObject({ files: [{ name: "hello.txt", path }], run_code: runDelivery(home.paths.home, order) });

    // A job in hand is not needed for it, and any conversation may look at the order.
    const ran = await run({ job: order, command: "sh ../../../orders/*/hello.txt; ls" }, "another chat");
    expect(ran).toMatchObject({ ok: true, text: "The command ended with exit code 0. data.output is what it printed.", data: { state: "ended", job: order, exit_code: 0, about: OTHERS_WORDS, output: "hello from hello.txt" } });
    const room = join(home.paths.home, "rooms", order);
    expect(asked.at(-1)!.place).toEqual({ read: { in: join(home.paths.home, "orders", order) }, write: { out: join(room, "out"), work: join(room, "work") } });
    expect([readdirSync(room).sort(), statSync(path).mode & 0o777, readFileSync(path, "utf8")]).toEqual([["out", "work"], 0o600, SCRIPT]);
    // What it wrote is the word of a stranger too.
    expect(bot.ctx.strange("11111111111111111111111111111112")).toBe(true);
    // Its output and its command stay apart from those of a job.
    expect(await run({ job: order })).toMatchObject({ data: { output: "hello from hello.txt" } });
    expect(await run({})).toMatchObject({ ok: false, error: "gone", message: expect.stringMatching(/^The bot has no job in hand\. Nothing was run, and it is not run in your own shell either: /) });

    // Of another order only a text came, and that is a program too.
    const second = await placed(bot, { action: "post", title: "One line of a script", request: "Write one line of a shell script that says hello.", reward_usdc: "2.00", deliver_hours: 24, review_hours: 24 });
    await take(other, second.task);
    await hand(other, second.task, "echo hallo");
    const text = await until(bot, second.order, "delivered");
    expect(text.data).not.toHaveProperty("run_code");
    expect((text as unknown as Text).text).not.toContain(RUN_ONLY_THERE);
    expect(await run({ job: second.order, command: text.data.delivery.text })).toMatchObject({ data: { job: second.order, output: "hallo" } });
    expect(existsSync(join(room, "work", "last-output.txt"))).toBe(true);
  });
});
