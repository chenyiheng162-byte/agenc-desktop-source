/**
 * The one way to say yes: the passphrase, typed under exactly what it
 * decides. There is no unlocked state. The secret made from it goes into the
 * calls of this one yes and is cleared before the next page appears.
 */
import { BotFailure, type BotConfig } from "../contract.js";
import { afterChange } from "./bar.js";
import type { Home } from "./home.js";
import type { SetupTools } from "./setup.js";
import type { Body, Status, Ui } from "./pages.js";
import { askPassphrase } from "./passphrase.js";
import { ownerSecret } from "./secret.js";
import type { Talk } from "./talk.js";
import { span } from "./text.js";

/** What every page of a set up wallet works with. */
export interface App {
  readonly ui: Ui;
  readonly home: Home;
  readonly talk: Talk;
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** For another wallet in the place of this one. */
  readonly replace: SetupTools;
  config: BotConfig;
  status: Status;
}

/** A page that is left alone this long ends. Nothing on it is sent. */
export const PAGE_IDLE_MS = 10 * 60_000;

export const WRONG = "That is not your passphrase. Nothing was sent. Mind capital letters and spaces.";

/** The background part checks the passphrase before it does anything else with it, and marks this one refusal. */
export const wrongPassphrase = (error: unknown): boolean => error instanceof BotFailure && error.data?.passphrase === true;

/** The wallet service words it for AgenC Desktop, where the owner's wallet is the main balance. */
const here = (message: string): string => message.replace(/\b(Your|The|your|the) main balance\b/g, (_all, first: string) => /^[YT]/.test(first) ? "Your wallet" : "your wallet");

/** What went wrong, in words for the screen. The parts of this program pass sentences that are safe to show. */
export function why(app: Pick<App, "log">, error: unknown): string {
  if (error instanceof BotFailure) return here(error.message);
  app.log(error instanceof Error ? error.stack ?? error.message : String(error));
  return "AgenC did not answer. Nothing was changed.";
}

export interface YesPage {
  readonly title: string;
  /** What, how much, who pays, to whom. All of it stands above the line of typing. */
  readonly body: Body | (() => Body);
  /** What the screen says while it is sent. */
  readonly sending: string;
  /** Whether this page may stay when the window changed its size. If not, it throws ReadAgain and nothing was sent. */
  readonly stays?: () => boolean;
  /** Whether what it is about has changed. Then it throws PageOver and nothing was sent. */
  readonly over?: () => boolean;
}

/**
 * Ask for the passphrase and hand its secret (base64) to `use`, once. Null
 * when the person goes back. A wrong passphrase is asked for again. Every
 * other problem is the caller's.
 */
export async function withPassphrase<T>(app: App, page: YesPage, use: (secret: string) => Promise<T>): Promise<T | null> {
  const { ui, talk } = app;
  let trouble: string | null = null;
  for (;;) {
    const { waitUntil } = await talk.ask("owner.state", {});
    if (waitUntil !== null && waitUntil > app.now()) {
      const pick = await ui.choose<"back" | "again">({
        title: "Too many wrong tries",
        body: () => ["To keep others out, the next try counts only after a short wait.", "",
          { text: `Wait ${span(waitUntil - app.now() + 999)}.`, tone: "strong" }],
        idleMs: PAGE_IDLE_MS,
        options: [{ key: "b", label: "Back", value: "back" }],
        expires: { at: waitUntil, value: "again" },
      });
      if (pick === "back") return null;
      continue;
    }
    const said = trouble;
    const body = (): Body => [
      ...(said === null ? [] : [{ text: said, tone: "alarm" as const }, ""]),
      ...(typeof page.body === "function" ? page.body() : page.body),
    ];
    const passphrase = await askPassphrase(ui, page.title, typeof page.body === "function" ? body : body(), PAGE_IDLE_MS, page);
    if (passphrase === null) return null;
    ui.busy(page.title, [page.sending]);
    let secret: Buffer;
    try {
      secret = await ownerSecret(passphrase, app.config.ownerSalt);
    } finally {
      passphrase.fill(0);
    }
    let answer: T;
    try {
      answer = await use(secret.toString("base64"));
    } catch (error) {
      if (!wrongPassphrase(error)) throw error;
      trouble = WRONG;
      continue;
    } finally {
      secret.fill(0);
    }
    await afterChange(app);
    return answer;
  }
}
