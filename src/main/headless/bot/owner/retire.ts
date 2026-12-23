/**
 * The end of the bot's paid work. The marketplace keeps a deposit from
 * everybody who takes jobs, and gives it back only to one who stops for good.
 * That cannot be undone, so the page says first what comes back and what is
 * lost, and it waits until nothing is under way any more.
 */
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";
import { BotFailure } from "../contract.js";
import { amountOf, words } from "../money.js";
import { sentOrders } from "./asks.js";
import { turnOff } from "./limits.js";
import { Interrupted, type Line } from "./pages.js";
import { bringBack } from "./purse.js";
import { LostAnswer } from "./talk.js";
import { PAGE_IDLE_MS, why, withPassphrase, type App } from "./yes.js";

const TITLE = "Stop working for good";
const several = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

/** What still has to end first, in words, or null. */
async function underWay(app: App): Promise<string | null> {
  const [{ jobs, orders }, { asks }, transfers] = [await app.talk.ask("status", {}), await app.talk.ask("asks.list", {}), await app.talk.read("wallet.pendingTransfers", {})];
  const sent = asks.filter(({ state }) => state === "approved" || state === "unknown").length + transfers.filter(({ outcome }) => outcome.state === "pending").length;
  const placed = sentOrders(orders, asks).length;
  const open = ([[jobs.length, "job"], [placed, "order"], [orders.length - placed, "request"], [sent, "payment"]] as const).filter(([count]) => count > 0).map(([count, one]) => several(count, one));
  return open.length === 0 ? null : `Not now: ${open.join(" and ")} ${open.length === 1 && /^1 /.test(open[0]!) ? "is" : "are"} still open.`;
}

/** The wallet service's own refusal, without the names of switches that only AgenC Desktop has. */
function refusal(app: App, error: unknown): string {
  const said = why(app, error);
  return /\bEarns\b/.test(said) ? "Your bot still has a job that is not finished or not paid. Wait until it is." : said;
}

const botOf = async (app: App): Promise<AgentView> => {
  const bot = (await app.talk.read("overview", { fresh: true })).agents.find(({ id }) => id === app.config.agentId);
  if (!bot) throw new BotFailure("failed", "The bot's wallet could not be read. Try again in a minute.", "later");
  return bot;
};

export async function stopForGood(app: App): Promise<void> {
  const { ui, talk, config } = app;
  ui.busy(TITLE, ["Looking at what is still under way."]);
  const { earn } = await botOf(app);
  if (earn.retired || earn.retire === null) {
    await bringBack(app, [earn.retired ? "Your bot stopped working for good already." : "Your bot never took a job here, so no deposit is locked.", ""]);
    return;
  }
  const open = await underWay(app) ?? earn.retire.refusal;
  if (open !== null && !/\bEarns\b/.test(open)) {
    await ui.read({ title: TITLE, body: [{ text: open, tone: "alarm" }, "", "Come back when it is finished. To take no new work until then, turn the limits off."], idleMs: PAGE_IDLE_MS });
    return;
  }
  const deposit = words(amountOf(earn.setAside));
  const row = (label: string, value: string, tone: Line["tone"] = "plain"): Line => ({ text: `${label.padEnd(11)} ${value}`, hang: 12, tone });
  const facts: Line[] = [
    row("Comes back", `${deposit}, the deposit for taking jobs, to the bot's wallet`, "strong"),
    row("Is lost", "its place on the marketplace, its services there and its ratings"),
    row("Costs", "a few network fees, together less than 0.001 SOL"),
    { text: "This cannot be undone: this wallet never takes a job again. Your bot can still order from others.", tone: "strong" },
  ];
  const sure = await ui.choose<"back" | "go">({
    title: TITLE, body: facts, idleMs: PAGE_IDLE_MS,
    options: [{ key: "b", label: "Back, change nothing", value: "back" }, { key: "y", label: "Yes, stop for good, my passphrase comes next", value: "go" }],
    needsAll: ["go"],
  });
  if (sure === "back") return;
  let lost = false;
  try {
    const done = await withPassphrase(app, { title: TITLE, body: [...facts, { text: "" }, { text: "Type your passphrase to stop for good." }], sending: "Taking your bot off the marketplace. This can take a minute." }, async (secret) => {
      // The passphrase first, with something harmless: a wrong one must not switch anything off.
      await talk.ask("owner.run", { secret, method: "overview", params: { localOnly: true } });
      // Nobody gives it a new job while it stops. Switching off is always free.
      await talk.read("earn.set", { agentId: config.agentId, enabled: false });
      try {
        await talk.order("owner.run", { secret, method: "agents.retire", params: { agentId: config.agentId } });
      } catch (error) {
        // The network can have taken it and only its answer is missing. Then the marketplace itself is asked, below.
        if (!(error instanceof LostAnswer) && !(error instanceof BotFailure && ["offline", "unknown_outcome"].includes(error.error))) throw error;
        lost = true;
      }
      return true;
    });
    if (done === null) return;
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    await ui.read({ title: "Your bot was not stopped", body: [{ text: refusal(app, error), tone: "alarm" }, "", "The deposit stays where it is, and your bot takes no new jobs now. You can try again. To let it work again, write to it: Find a job."], idleMs: PAGE_IDLE_MS });
    return;
  }
  ui.busy(TITLE, ["Looking whether the marketplace has taken it off."]);
  // The wallet service can be gone for a moment as well. Then nobody knows yet, and the page says that.
  if (lost && !await botOf(app).then((bot) => bot.earn.retired, (error: unknown) => { why(app, error); return false; })) {
    await ui.read({ title: "The answer is not here yet", body: ["AgenC does not know yet whether your bot was taken off. Come back here in a few minutes and look again."], idleMs: PAGE_IDLE_MS });
    return;
  }
  await turnOff(app).catch(() => undefined);
  await bringBack(app, [{ text: `Your bot stopped working for good. The deposit of ${deposit} is in its wallet again. All limits are off.`, tone: "good" }, ""]);
}
