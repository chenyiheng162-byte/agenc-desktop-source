/** The owner's first page once a wallet is there: what waits, what the bot may do, and the way to every other page. */
import type { BotStatus, LimitsView } from "../contract.js";
import { COMMAND } from "../words.js";
import { byItself, decisions, sentOrders, undecided, waiting } from "./asks.js";
import { backup, readNeed } from "./backup.js";
import { BACKUP_WORDS, type BackupNeed } from "./backups.js";
import { refreshStatus } from "./bar.js";
import { limitsPage, turnOff } from "./limits.js";
import { more } from "./more.js";
import { Interrupted, type Line } from "./pages.js";
import { purse } from "./purse.js";
import { foundWords, goOnHere, RESTORE_WAITS, restoreWaits, stillWaits, unknownFrom } from "./restored.js";
import { PAGE_IDLE_MS, why, type App } from "./yes.js";

/** A person can sit here while the bot asks for something in the chat. The page says so by itself. */
const LOOK_AGAIN_MS = 5_000;

interface Seen {
  readonly now: BotStatus | null;
  /** Why the wallet service does not answer, in words for the owner. */
  readonly silent: string | null;
  readonly need: BackupNeed;
  readonly note: boolean;
  /** Requests without an answer. */
  readonly open: number;
  /** Orders that were sent and are not over. */
  readonly orders: number;
  /** Payments the owner said no to, which the marketplace still makes by itself. */
  readonly left: readonly string[];
  /** The wallet came from a backup, and nobody said yet that the old computer is gone. */
  readonly restored: boolean;
  /** Orders the wallet did not know: still looked for, or found and under way. */
  readonly found: string | null;
}

async function look(app: App): Promise<Seen> {
  let now = await refreshStatus(app);
  // It may only be starting. What keeps it from that, such as a damaged key file, is the first thing the owner has to know.
  const silent = now?.ready ? null : await app.talk.ask("owner.state", {}).then(() => null, (error: unknown) => why(app, error));
  if (silent === null && !now?.ready) now = await refreshStatus(app);
  const [{ need, note, view }, { asks }] = [await readNeed(app, silent === null), await app.talk.ask("asks.list", {})];
  const orders = sentOrders(now?.orders ?? [], asks).length, found = view?.restoredOrders;
  const tell = found && (found.state === "looking" || (found.found > 0 && orders > 0));
  return { now, silent, need, note: note !== null, open: waiting(asks).length, orders, left: undecided(asks, app.now()).map(byItself),
    restored: silent === null ? await stillWaits(app) : restoreWaits(app.home),
    found: tell ? foundWords(found, unknownFrom(app.home)) : null };
}

/** Nobody says that they are off before the wallet service has said it. */
const limitsLabel = (now: BotStatus | null): string => now?.limits ? `Limits: ${now.limits.state === "on" ? "on" : "off"}` : "Limits";
const waitingWords = (count: number): string => count === 0 ? "Nothing waits for you." : count === 1 ? "1 thing waits for you." : `${count} things wait for you.`;

/** Lines for what is not decided. The rest is a count. */
const MOST = 3;
const leftLines = (left: readonly string[]): Line[] => left.length === 0 ? [] : [
  { text: "" }, ...left.slice(0, MOST).map((text): Line => ({ text, tone: "alarm" })), ...(left.length > MOST ? [{ text: `And ${left.length - MOST} more.` }] : []),
];

function running({ now, orders }: Seen): string[] {
  const jobs = now?.jobs.length ?? 0;
  return [
    ...(jobs > 0 ? [`Your bot works on ${jobs} job${jobs === 1 ? "" : "s"}.`] : []),
    ...(orders > 0 ? [`${orders} order${orders === 1 ? " is" : "s are"} under way.`] : []),
  ];
}

/** The S key, on every page: no question and no passphrase. */
export async function stopEverything(app: App): Promise<void> {
  let view: LimitsView | null = null;
  let trouble = "";
  try {
    view = await turnOff(app);
  } catch (error) {
    trouble = why(app, error);
  }
  await refreshStatus(app);
  await app.ui.read(view !== null
    ? {
        title: "Everything is off", idleMs: null,
        body: [{ text: "Your bot takes no new job and places no new order.", tone: "good" }, "",
          "Work that is already in hand is finished, so that no deposit is lost. New limits switch it on again."],
      }
    : {
        title: "It could not be turned off", idleMs: null,
        body: [{ text: trouble, tone: "alarm" }, "", "Please try again. To stop all of AgenC at once, close this page and type in a terminal: " + COMMAND + " stop"],
      });
}

/** The wallet service switched the limits off by itself, and says why. */
const switchedOff = (now: BotStatus | null): Line[] => now?.limits?.note ? [{ text: now.limits.note, tone: "alarm" }, { text: "" }] : [];

function reminder(need: BackupNeed): Line[] {
  return need === "good" ? [] : [{ text: BACKUP_WORDS[need], tone: "alarm" }, { text: "" }];
}

/** Runs until the person closes it. `fresh`: right after a setup, whose next step is a backup. */
export async function start(app: App, fresh = false): Promise<void> {
  const { ui } = app;
  let first = fresh;
  for (;;) {
    try {
      if (first) {
        first = false;
        await refreshStatus(app);
        if (await stillWaits(app)) await goOnHere(app);
        else if ((await readNeed(app)).need !== "good") await backup(app);
      }
      ui.busy("AgenC", ["Asking what is going on."]);
      let seen = await look(app);
      const { restored } = seen;
      const aside: App = { ...app, talk: app.talk.apart() };
      let looking = false;
      let over = false;
      const again = setInterval(() => {
        if (looking) return;
        looking = true;
        // Nobody asked for this look. When it does not work the page stays as it is.
        void look(aside).then((next) => {
          if (over) return;
          seen = next;
          app.status = aside.status;
        }, () => undefined).finally(() => { looking = false; });
      }, LOOK_AGAIN_MS);
      const pick = await ui.choose<"asks" | "limits" | "purse" | "backup" | "more" | "restored" | "leave">({
        title: "Your bot in AgenC Market",
        body: () => [...(seen.silent === null ? [] : [{ text: seen.silent, tone: "alarm" as const }, ""]), ...(seen.restored ? [{ text: RESTORE_WAITS, tone: "alarm" as const }, ""] : []), ...reminder(seen.need), ...switchedOff(seen.now),
          { text: waitingWords(seen.open + seen.left.length), tone: "strong" }, ...running(seen), ...(seen.found === null ? [] : [seen.found]), ...leftLines(seen.left)],
        idleMs: PAGE_IDLE_MS,
        options: () => [
          { key: "1", label: seen.open + seen.left.length === 0 ? "What waits for you" : `Decide: ${seen.open + seen.left.length} waiting`, value: "asks" },
          { key: "2", label: limitsLabel(seen.now), value: "limits" },
          { key: "3", label: "Money", value: "purse" },
          { key: "4", label: `Backup: ${seen.need === "good" ? "safe" : seen.note ? "not safe yet" : "none yet"}`, value: "backup" },
          { key: "5", label: "More", value: "more" },
          ...(restored ? [{ key: "g", label: "Let your bot work here again", value: "restored" as const }] : []),
          { key: "q", label: "Close", value: "leave" },
        ],
        preselected: seen.open + seen.left.length > 0 ? 0 : restored ? 5 : seen.need === "none" ? 3 : 5,
      }).finally(() => {
        over = true;
        clearInterval(again);
        aside.talk.close();
      });
      if (pick === "leave") return;
      if (pick === "asks") await decisions(app);
      else if (pick === "limits") await limitsPage(app);
      else if (pick === "purse") await purse(app);
      else if (pick === "backup") await backup(app);
      else if (pick === "restored") await goOnHere(app);
      else if (await more(app) === "leave") return;
    } catch (error) {
      if (error instanceof Interrupted) {
        if (error.reason !== "stop") throw error;
        await stopEverything(app);
        continue;
      }
      const sentence = why(app, error);
      const pick = await ui.choose<"again" | "leave">({
        title: "That did not work", body: [{ text: sentence, tone: "alarm" }, "", "Nothing you typed is kept."], idleMs: PAGE_IDLE_MS,
        options: [{ key: "1", label: "Back to the first page", value: "again" }, { key: "q", label: "Close", value: "leave" }],
      });
      if (pick === "leave") return;
    }
  }
}
