/**
 * Where to send money. Shown only right after the passphrase opened the
 * wallet, and only when the passphrase belongs to this very address: its
 * secret is made with a salt that follows from the address, so an address
 * that somebody put into a file does not fit the owner's passphrase.
 */
import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { qrMatrix } from "../../../../renderer/src/components/market/qr.js";
import { BotFailure } from "../contract.js";
import type { Line } from "./pages.js";
import { saltOf } from "./secret.js";
import { PAGE_IDLE_MS, withPassphrase, type App } from "./yes.js";

/** Light modules around the code, so that a camera finds its edge. */
const QUIET = 2;
/** Rows of a window that holds the whole code. */
const CODE_ROWS = 24;

/** A code in half letters: two rows of it in one row of the window. */
export function codeLines(text: string): Line[] {
  const modules = qrMatrix(text);
  const size = modules.length + 2 * QUIET;
  const dark = (row: number, column: number): boolean => modules[row - QUIET]?.[column - QUIET] === true;
  return Array.from({ length: Math.ceil(size / 2) }, (_, row) => ({
    tone: "picture" as const,
    text: Array.from({ length: size }, (_, column) => {
      const [top, bottom] = [dark(row * 2, column), dark(row * 2 + 1, column)];
      return top ? bottom ? "█" : "▀" : bottom ? "▄" : " ";
    }).join(""),
  }));
}

/** Whether this terminal shows half letters. An old one shows question marks instead. */
const drawsCodes = (env: NodeJS.ProcessEnv = process.env): boolean =>
  Boolean(env.VTE_VERSION) || /utf-?8/i.test(env.LC_ALL || env.LC_CTYPE || env.LANG || "");

/** The owner's address, after the passphrase. Null when the person goes back. */
async function provenAddress(app: App): Promise<string | null> {
  return withPassphrase(app, {
    title: "Where to send money",
    body: ["Your address is shown only after your passphrase. If it opens this wallet, the wallet is yours and the address is the right one."],
    sending: "Opening your wallet.",
  }, async (secret) => {
    const view = await app.talk.ask("owner.run", { secret, method: "overview", params: { localOnly: true } }) as WalletOverview;
    // The secret that just opened the wallet was made for this address alone.
    if (saltOf(view.main.address) !== app.config.ownerSalt) {
      throw new BotFailure("failed", "The files of this wallet do not fit together. Do not send money to it. Bring it back from your backup.");
    }
    return view.main.address;
  });
}

export async function addresses(app: App): Promise<void> {
  const { ui } = app;
  const address = await provenAddress(app);
  if (address === null) return;
  for (;;) {
    const room = drawsCodes() && ui.size.rows >= CODE_ROWS;
    const pick = await ui.choose<"code" | "back">({
      title: "Where to send money",
      body: [
        "To add money, send USDC or SOL on Solana to your own wallet:",
        { text: address, tone: "strong" },
        "",
        "Your bot gets its money from there, when you send it on the page before.",
        "",
        "Send a small amount first. Money sent to a wrong address is gone. No bot and no chat ever has to tell you this address.",
      ],
      idleMs: PAGE_IDLE_MS,
      options: [...(room ? [{ key: "1", label: "Show it as a code for a camera", value: "code" as const }] : []), { key: "b", label: "Back", value: "back" }],
      preselected: room ? 1 : 0,
    });
    if (pick === "back") return;
    await ui.read({ title: address, body: codeLines(address), idleMs: PAGE_IDLE_MS, dense: true, next: "Back" });
  }
}
