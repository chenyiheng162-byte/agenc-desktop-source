/**
 * `agenc-market owner`: the owner's own screen, in a terminal window the
 * person controls. Nothing on it stays unlocked. A bot may open it, because
 * it can decide nothing here.
 */
import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { version } from "../../../../../package.json";
import { ensureBackground } from "../background/ensure.js";
import { takeLock } from "../background/lock.js";
import { packagedService } from "../background/service.js";
import type { OpenWallet } from "../background/wallet.js";
import { connectBot } from "../channel/client.js";
import { BotFailure, type BotClient, type BotConfig, type BotPaths } from "../contract.js";
import { privateFolder } from "../paths.js";
import { nodeCommand, programFile, serviceFile } from "../programs.js";
import { COMMAND } from "../words.js";
import { greet } from "./greeting.js";
import { Home } from "./home.js";
import { Interrupted, ownTerminal, Ui, type InterruptReason, type TerminalPort } from "./pages.js";
import { reason, setup, type SetupTools } from "./setup.js";
import { start } from "./start.js";
import { Talk } from "./talk.js";
import { fold } from "./text.js";
import { digitsOf, insideWindow, isWindowId, newWindowId, openingWords, openWindow, screenState, thisComputer, Windows, windowTitle, type WindowSystem } from "./windows.js";
import { PAGE_IDLE_MS, type App } from "./yes.js";

/** What the screen needs of the rest of the program. Tests bring their own. */
export interface ScreenDeps {
  readonly network: BotConfig["network"];
  readonly version: string;
  readonly open: OpenWallet;
  /** The wallet service's program and the arguments before its own. */
  readonly program: readonly string[];
  /** Runs this program again, for a new window. */
  readonly command: readonly string[];
  readonly connect: () => Promise<BotClient>;
  readonly windows: WindowSystem;
  readonly terminal: () => TerminalPort | null;
  /** Whether a person can see the terminal this runs in. */
  readonly seen: () => boolean;
  readonly now: () => number;
}

function deps(paths: BotPaths, setting: Partial<ScreenDeps>): ScreenDeps {
  const service = serviceFile();
  return {
    network: "mainnet", version, open: packagedService(), program: service === null ? [] : nodeCommand(service),
    command: process.env.AGENC_MARKET_COMMAND ? [process.env.AGENC_MARKET_COMMAND, "owner"] : [...nodeCommand(programFile()), "owner"],
    connect: () => ensureBackground(paths, "owner"), windows: thisComputer(), terminal: ownTerminal, seen: insideWindow, now: Date.now,
    ...setting,
  };
}

const USE = `agenc-market owner                       the owner's screen
agenc-market owner --open                open it in a window, on the display the owner sees
agenc-market owner --open --display :2   on this display
agenc-market owner --state               is it waiting, saved or closed
agenc-market owner --here                use this terminal, whatever shows it`;

/** `setting`: which money and which wallet service, as the command line has them. */
export async function openScreen(paths: BotPaths, args: readonly string[], setting: Partial<ScreenDeps> = {}): Promise<number> {
  const given = deps(paths, setting);
  // Notes of Node about its own parts would stand in the middle of a page.
  process.removeAllListeners("warning");
  process.on("warning", () => undefined);
  process.umask(0o077);
  const home = new Home(paths);
  const [word, id, ...more] = args;
  const say = (line: string) => void process.stdout.write(`${line}\n`);
  if (word === "--state") {
    say(JSON.stringify(screenState(home)));
    return 0;
  }
  if (word === "--window") return isWindowId(id) ? show(home, given, id, true) : 2;
  const wanted = id === "--display" ? more[0] : undefined;
  if ((word !== undefined && word !== "--open" && word !== "--here") || (id !== undefined && !(word === "--open" && /^:\d{1,5}$/.test(wanted ?? "") && more.length === 1))) {
    say(USE);
    return word === "--help" ? 0 : 2;
  }
  // In a bot's own shell nobody sees the page, and what is typed there is read by the bot.
  if (word === "--here" || (word === undefined && given.terminal() !== null && given.seen())) {
    return show(home, given, newWindowId(), false);
  }
  home.prepare();
  const opening = await openWindow(home, given.command, { wanted, system: given.windows, now: given.now });
  say(openingWords(opening));
  return opening.kind === "opened" || opening.kind === "in-use" ? 0 : 1;
}

/** What went wrong inside, for whoever helps later. No passphrase, code or key ever comes here. */
function logger(home: Home): (line: string) => void {
  return (line) => {
    try {
      privateFolder(home.path("log"));
      appendFileSync(home.path("log", "owner.log"), `${new Date().toISOString()} ${line.replace(/\s+/g, " ").slice(0, 2_000)}\n`, { mode: 0o600 });
    } catch {
      // A full disk must not end the screen.
    }
  };
}

/** End the background part and keep it from starting while `work` runs. */
async function alone<T>(paths: BotPaths, work: () => Promise<T>): Promise<T> {
  for (const end = Date.now() + 60_000; ;) {
    const client = await connectBot(paths, "cli").catch(() => null);
    if (client) {
      await client.call("stop", {}).catch(() => undefined);
      await Promise.race([client.closed, delay(25_000)]);
      client.close();
    }
    const unlock = takeLock(paths.lock);
    if (unlock !== null) {
      try {
        return await work();
      } finally {
        unlock();
      }
    }
    if (Date.now() > end) throw new BotFailure("busy", "AgenC is still busy on this computer. Try again in a minute.", "later");
    await delay(500);
  }
}

/**
 * Clean up after a setup that was cut off. A move that had begun is finished before any page says what is here, whoever
 * holds the folder now. The rest is only litter: it waits while another window or the background part works.
 */
async function tidy(home: Home, ui: Ui, log: (line: string) => void): Promise<void> {
  if (home.unfinished()) {
    ui.busy("One moment", ["The last setup was cut off. Finishing it."]);
    await alone(home.paths, async () => { if (home.recover() === "finished") log("an interrupted setup was finished"); });
    return;
  }
  const unlock = takeLock(home.paths.lock);
  if (unlock === null) return;
  try {
    home.recover();
  } finally {
    unlock();
  }
}

const ENDINGS: Readonly<Record<InterruptReason, string>> = {
  gone: "", stop: "", elsewhere: "", quit: "You closed it.", idle: "Nobody pressed a key for a long time.",
  ended: "The AgenC screen is open in another window, or it is no longer needed.",
};

/**
 * What stays when a window outlives its program. The owner must never type a
 * passphrase into something that only looks as if it listened.
 */
const over = (why: string, columns: number): string => ["The AgenC screen is closed.", why, "The program in this window has ended. Nothing that is typed here is read by AgenC.",
  `To open the screen again, ask your bot, or type in a terminal: ${COMMAND} owner`].filter(Boolean).flatMap((line) => fold(line, Math.max(20, columns - 1))).join("\n");

/** The pages, until the person closes them. `own`: the window was opened for this program and holds nothing else. */
async function show(home: Home, given: ScreenDeps, id: string, own: boolean): Promise<number> {
  const terminal = given.terminal();
  if (terminal === null) throw new BotFailure("bad_input", "The AgenC screen needs a terminal window of its own.");
  const { now } = given;
  const log = logger(home);
  home.prepare();
  // A window in the front, and a sound: what a terminal can do for somebody who looks for it.
  const window = new Windows(home).enter(id, terminal.columns, terminal.rows, () => terminal.write("\x1b[1t\x1b[5t\x07"));
  const app: { now: App | null } = { now: null };
  let wallet = "none yet";
  // The bot named these digits in the chat. A window the person opened by hand has none to compare.
  const digits = own ? digitsOf(id) : null;
  const ui = new Ui(terminal, () => app.now?.status ?? { wallet, risk: null, canStop: false }, now, window, (state) => windowTitle(id, state),
    digits === null ? undefined : `AgenC Market screen ${digits}`);
  const tools: SetupTools = {
    ui, log, digits, alone: (work) => alone(home.paths, work), tidy: () => tidy(home, ui, log), settled: () => { wallet = "saved"; },
    making: { home, network: given.network, version: given.version, open: given.open, program: given.program, now, log },
  };
  const talk = new Talk(given.connect);
  /** The first page comes next. While that one is up nothing is read, and a very long silence ends the window. */
  let greeting = true;
  let last = "";
  let code = 0;
  try {
    for (;;) {
      try {
        await tools.tidy();
        const known = home.config();
        const confirmed = known !== null && home.confirmed();
        wallet = known === null ? "none yet" : confirmed ? "saved" : "not confirmed";
        if (confirmed && greeting) {
          talk.close();
          const pick = await greet(tools, known);
          if (pick === "leave") return code;
          if (pick === "aside") continue;
        }
        greeting = false;
        const config = confirmed ? known : await setup(tools);
        if (config === null) {
          last = "The setup is not finished. No wallet was saved.";
          return code;
        }
        app.now ??= { ui, home, talk, now, log, replace: tools, config, status: { wallet: "saved", risk: null, canStop: false } };
        app.now.config = config;
        await start(app.now, !confirmed);
        last = "Your wallet is saved. To go on, write to your bot in the chat.";
        return code;
      } catch (error) {
        if (!(error instanceof Interrupted) || (error.reason !== "elsewhere" && error.reason !== "idle") || (error.reason === "idle" && greeting)) throw error;
        // Nobody is here any more, or the person went on in another window. This one goes back to its first page.
        window.rest();
        greeting = true;
        if (error.reason === "elsewhere") {
          await ui.read({
            title: "The AgenC screen is in use in another window",
            body: ["Somebody went on there. Nothing that was typed here was kept.", "", "Press any key to use this window instead. While somebody types there, this one waits."],
            idleMs: null, next: "Use this window",
          });
        }
      }
    }
  } catch (error) {
    if (error instanceof Interrupted) last = ENDINGS[error.reason];
    else {
      last = reason(error, log);
      code = 1;
      // A window that closes at once would take the reason with it.
      await ui.read({ title: "AgenC cannot go on", body: [{ text: last, tone: "alarm" }], idleMs: PAGE_IDLE_MS, next: "Close" }).catch(() => undefined);
    }
    return code;
  } finally {
    talk.close();
    window.leave();
    ui.close();
    // A window of its own is wiped first: nothing of the pages stays behind this.
    process.stdout.write(`${own ? "\x1b[2J\x1b[H" : ""}${over(last, terminal.columns)}\n`);
  }
}
