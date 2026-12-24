/** What the owner's pages have in common: what they work with, and how they say that something went wrong. */
import { BotFailure, type BotConfig } from "../contract.js";
import type { Home } from "./home.js";
import type { Status, Ui } from "./pages.js";
import type { SetupTools } from "./setup.js";
import type { Talk } from "./talk.js";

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

/** The wallet service words it for AgenC Desktop, where the owner's wallet is the main balance. */
const here = (message: string): string => message.replace(/\b(Your|The|your|the) main balance\b/g, (_all, first: string) => /^[YT]/.test(first) ? "Your wallet" : "your wallet");

/** What went wrong, in words for the screen. The parts of this program pass sentences that are safe to show. */
export function why(app: Pick<App, "log">, error: unknown): string {
  if (error instanceof BotFailure) return here(error.message);
  app.log(error instanceof Error ? error.stack ?? error.message : String(error));
  return "AgenC did not answer. Nothing was changed.";
}
