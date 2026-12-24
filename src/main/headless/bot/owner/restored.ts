/**
 * A wallet that came from a backup takes no job and offers no service until
 * its owner says that the old computer is off. Otherwise two computers could
 * do the same work. The wallet service holds that back by itself. This is the
 * page that lets it go on, with the passphrase.
 */
import type { RecoveryView } from "../../../../vendor/agenc-wallet/business.js";
import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { privateFolder } from "../paths.js";
import { readWhole, writeWhole } from "../store/lines.js";
import { lettingIn } from "../work/hand.js";
import { when } from "../words.js";
import type { Home, StateNote } from "./home.js";
import type { Line } from "./pages.js";
import { LostAnswer } from "./talk.js";
import { letters } from "./text.js";
import { PAGE_IDLE_MS, why, withPassphrase, type App } from "./yes.js";

const NOTE = "restored.json";
/** `settled`: the old computer is gone. The note stays, because a page still says from when the wallet is. */
interface RestoreNote { readonly v: 1; readonly at: number; readonly madeAt: number; readonly settled?: true }
/** Lines for what is in hand. The rest is a count. */
const MOST = 5;

const file = (home: Home): string => home.path("state", NOTE);
/** Null where nobody brought back a backup. One that cannot be read says only that somebody did. */
function noteOf(home: Home): Partial<RestoreNote> | null {
  try {
    return readWhole<RestoreNote>(file(home));
  } catch {
    return {};
  }
}

/**
 * It comes into place together with the wallet (home.ts), so that the first page knows without asking the network, also
 * when the power went before anybody saw the wallet. `madeAt`: when the backup was made.
 */
export const restoreNote = (now: number, madeAt: number): StateNote => ({ name: NOTE, text: `${JSON.stringify({ v: 1, at: now, madeAt })}\n` });

export function noteRestore(home: Home, now: number, madeAt: number): void {
  privateFolder(home.path("state"));
  writeWhole(file(home), restoreNote(now, madeAt).text);
}

/** What the wallet service found on the marketplace of orders that were not in its records. */
type FoundOrders = NonNullable<WalletOverview["restoredOrders"]>;
/** `from`: "after your backup". Nobody says that there are none before the look has succeeded. */
export const foundWords = ({ state, found }: FoundOrders, from: string): string => state === "looking" ? `AgenC still looks for orders from ${from}.`
  : found === 0 ? `No order from ${from} was found.` : found === 1 ? `1 order from ${from} was found.` : `${found} orders from ${from} were found.`;

/** Which orders the wallet did not know. It can be older than the last one without a backup as well: a computer that is replaced can bring back an older folder. */
export const unknownFrom = (home: Home): string => noteOf(home) === null ? "before this computer was replaced" : "after your backup";

/** From when the backup is, and what came after it. */
function since(home: Home, orders: FoundOrders | undefined): Line[] {
  const madeAt = noteOf(home)?.madeAt;
  return madeAt === undefined ? [] : [{ text: `The backup is from ${when(madeAt)}. ${orders === undefined ? "What your bot ordered or took after that is not in it." : foundWords(orders, "after it")}` }];
}

export function restoreWaits(home: Home): boolean {
  const note = noteOf(home);
  return note !== null && note.settled !== true;
}

/** When the backup was made whose wallet still waits for the owner's word. What it knows is so old. Null: nobody can say when. Undefined: none waits. */
export function waitsSince(home: Home): number | null | undefined {
  const note = noteOf(home);
  return note === null || note.settled === true ? undefined : note.madeAt ?? null;
}

/** The owner's word is there. */
export function restoreSettled(home: Home): void {
  const note = noteOf(home);
  if (note === null) return;
  try {
    writeWhole(file(home), `${JSON.stringify({ ...note, settled: true })}\n`);
  } catch {
    // A full disk. The wallet service is asked again at the next look.
  }
}

/** The same, and asked of the wallet service: the bot has a request of its own for it, which the owner may have answered. */
export async function stillWaits(app: Pick<App, "home" | "talk">): Promise<boolean> {
  if (!restoreWaits(app.home)) return false;
  const view = await app.talk.read("business.status", {}).catch(() => undefined);
  if (view === undefined || view?.requiresConsent === true) return true;
  restoreSettled(app.home);
  return false;
}

export const RESTORE_WAITS = "Your wallet came from a backup. Your bot takes no job here until you say that the old computer is gone.";

function inHand(view: RecoveryView): Line[] {
  const rows = view.obligations.map(({ role, title, unclaimed }): Line => ({
    text: `- ${role === "working" ? unclaimed ? "Somebody ordered from your bot" : "Your bot's job" : "Your bot's order"}: ${letters(title, 80)}`, hang: 2,
  }));
  if (rows.length === 0) return [];
  return [{ text: "" }, { text: "Left from the old computer:", tone: "strong" }, ...rows.slice(0, MOST), ...(rows.length > MOST ? [{ text: `- and ${rows.length - MOST} more` }] : [])];
}

/**
 * The bot's registration came back with the wallet. Where switching it on costs nothing, the same yes covers it: a job that
 * was in hand can be handed in only with it. Answers false when it needs a yes of its own.
 */
async function workAgain({ talk, home, now, config: { agentId } }: App, secret: string): Promise<boolean> {
  return lettingIn({ paths: home.paths, now }, async () => {
    const quote = await talk.read("work.quoteManual", { agentId });
    if ([quote.registration, quote.totalFromMain].some(({ lamports }) => BigInt(lamports) > 0n)) return false;
    await talk.order("owner.run", { secret, method: "work.startManual", params: { agentId, fundingQuoteId: quote.quoteId } });
    return true;
  });
}

/** Ask once more what the wallet service holds back, and let it go on. */
export async function goOnHere(app: App): Promise<void> {
  const { ui, home, talk, now } = app;
  const title = "Let your bot work on this computer again";
  let trouble: string | null = null;
  for (;;) {
    ui.busy(title, ["Reading what the old computer left."]);
    const orders = (await talk.read("overview", { localOnly: true }).catch(() => null))?.restoredOrders;
    let view: RecoveryView | null = null;
    try {
      view = await talk.read("business.status", {});
      if (view === null || !view.requiresConsent) {
        restoreSettled(home);
        return;
      }
    } catch (error) {
      trouble = why(app, error);
    }
    const said = trouble;
    trouble = null;
    const pick = await ui.choose<"yes" | "again" | "back">({
      title,
      body: [
        ...(said === null ? [] : [{ text: said, tone: "alarm" as const }, ""]),
        "Your wallet came from a backup. Until you say yes here, your bot takes no job and offers no service on this computer.",
        { text: "The old computer must be gone. Two computers with the same wallet work against each other.", tone: "strong" },
        ...(view === null ? [] : inHand(view)), { text: "" }, ...since(home, orders),
      ],
      idleMs: PAGE_IDLE_MS,
      options: [
        { key: "b", label: "Not yet, or I do not know", value: "back" },
        ...(view === null ? [{ key: "a", label: "Try again", value: "again" as const }] : [{ key: "y", label: "It is gone, my passphrase comes next", value: "yes" as const }]),
      ],
      needsAll: ["yes"],
    });
    if (pick === "back") return;
    if (pick === "again") continue;
    const { restoredAt } = view!;
    try {
      const works = await withPassphrase(app, {
        title,
        body: ["The old computer is gone, or AgenC is stopped on it for good.", "", "The limits of the old computer do not come back. They are off until you set new ones.", "",
          "Type your passphrase to let your bot work here. It costs nothing and sends nothing."],
        sending: "Looking up what the old computer sent last. This can take a minute.",
      }, async (secret) => {
        await lettingIn({ paths: home.paths, now }, () => talk.order("owner.run", { secret, method: "business.resume", params: { restoredAt } }));
        // Without it the bot asks for it in the chat.
        return workAgain(app, secret).catch((error: unknown) => {
          app.log(`the registration was not switched on: ${String(error)}`);
          return false;
        });
      });
      if (works === null) continue;
      restoreSettled(home);
      await ui.read({
        title: "Your bot may work here now",
        body: [{ text: "Now write to your bot in the chat: Go on with your work.", tone: "strong" }, "",
          `${works ? "It goes on with what it had in hand." : "It asks you once more whether it may take paid jobs, then it goes on with what it had in hand."} Limits are off until you set new ones.`], idleMs: PAGE_IDLE_MS,
      });
      return;
    } catch (error) {
      // A lost answer is looked up: the next round reads whether it still waits.
      if (!(error instanceof LostAnswer)) trouble = why(app, error);
    }
  }
}
