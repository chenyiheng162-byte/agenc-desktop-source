/**
 * The one way to say yes: the passphrase, typed under exactly what it
 * decides. There is no unlocked state. The secret made from it goes into the
 * calls of this one yes and is cleared before the next page appears.
 */
import { BotFailure } from "../contract.js";
import { why, type App } from "./app.js";
import { afterChange } from "./bar.js";
import type { Body } from "./pages.js";
import { askPassphrase } from "./passphrase.js";
import { ownerSecret } from "./secret.js";
import { span } from "./text.js";

export { why, type App };

/** A page that is left alone this long ends. Nothing on it is sent. */
export const PAGE_IDLE_MS = 10 * 60_000;

export const WRONG = "That is not your passphrase. Nothing was sent. Mind capital letters and spaces.";

/** The background part checks the passphrase before it does anything else with it, and marks this one refusal. */
export const wrongPassphrase = (error: unknown): boolean => error instanceof BotFailure && error.data?.passphrase === true;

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
 * when the person goes back. A wrong passphrase is asked for again. While
 * nobody answers, this page says so and waits for the person: a caller that
 * tries again after a problem must never go round by itself. Every other
 * problem is the caller's.
 */
export async function withPassphrase<T>(app: App, page: YesPage, use: (secret: string) => Promise<T>): Promise<T | null> {
  const { ui, talk } = app;
  let trouble: string | null = null;
  for (;;) {
    let waitUntil: number | null;
    try {
      ({ waitUntil } = await talk.ask("owner.state", {}));
    } catch (error) {
      const pick = await ui.choose<"again" | "back">({
        title: page.title, body: [{ text: why(app, error), tone: "alarm" }], idleMs: PAGE_IDLE_MS,
        options: [{ key: "a", label: "Try again", value: "again" }, { key: "b", label: "Back", value: "back" }],
      });
      if (pick === "back") return null;
      ui.busy(page.title, ["Asking AgenC once more."]);
      continue;
    }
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
