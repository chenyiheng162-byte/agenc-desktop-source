/**
 * The first page of a wallet that is there already. Anything on this computer
 * can have set it up, so it says since when, and what to do when it was not
 * the person who reads it. It names no address.
 */
import type { BotConfig } from "../contract.js";
import { when } from "../words.js";
import { compare, NOT_YOURS, PROMPT_IDLE_MS, reason, type SetupTools } from "./setup.js";

/** "go": on to the other pages. "aside": the wallet was put aside, a setup comes next. "leave": close the window. */
export async function greet(tools: SetupTools, config: BotConfig): Promise<"go" | "aside" | "leave"> {
  const { ui, making, log } = tools;
  let trouble: string | null = null;
  for (;;) {
    const pick = await ui.choose<"go" | "not-mine" | "leave">({
      title: "Your own screen for AgenC Market",
      body: [
        ...(trouble === null ? [] : [{ text: trouble, tone: "alarm" as const }, ""]),
        "Here you decide what your bot may do and what it pays.",
        "",
        `AgenC is set up on this computer since ${when(config.createdAt)}.`,
        { text: NOT_YOURS, tone: "strong" },
        ...(tools.digits === null ? [] : ["", ...compare(tools.digits)]),
      ],
      idleMs: PROMPT_IDLE_MS,
      options: [
        { key: "1", label: "Go on", value: "go" },
        { key: "2", label: "I did not set this up", value: "not-mine" },
        { key: "q", label: "Close", value: "leave" },
      ],
    });
    if (pick !== "not-mine") return pick;
    const word = await ui.field({
      title: "Put this wallet aside",
      body: [
        "The wallet that is here now goes into the folder ~/.agenc-market/earlier. Nothing is deleted. Your bot stops. Then you make a wallet of your own.",
        "",
        "If it is yours and you only lost the passphrase, do the same. After it, bring the wallet back from your backup and choose a new passphrase.",
        "",
        { text: "To put it aside, type the word: aside", tone: "strong" },
      ],
      label: "Word", hidden: false, max: 12, idleMs: PROMPT_IDLE_MS, hint: (_length, note) => note ?? "",
    });
    if (word === null) continue;
    if (word.toString("latin1").trim().toLowerCase() !== "aside") {
      trouble = "Nothing was changed. The word was not typed.";
      continue;
    }
    ui.busy("Put this wallet aside", ["Stopping your bot, then moving the files."]);
    try {
      await tools.alone(async () => making.home.setAside(making.now()));
      return "aside";
    } catch (error) {
      trouble = reason(error, log);
    }
  }
}
