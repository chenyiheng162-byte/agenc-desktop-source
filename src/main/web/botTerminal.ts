import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { BotError, type BotClient, unavailable } from "./botClient.js";
import { providerSecrets } from "./machine.js";

export async function botTerminal(open: () => BotClient, question?: string) {
  const keys = providerSecrets(process.env);
  const chat = randomUUID();
  const controller = new AbortController();
  const stop = () => controller.abort();
  let late = false;
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const name of signals) process.once(name, stop);
  let client: BotClient | undefined;
  const ask = async (text: string) => {
    if (text.length > 65536 || keys.some(k => text.includes(k))) throw new BotError("Check the length and remove any keys.");
    client ??= open();
    const timer = setTimeout(() => { late = true; stop(); }, 180_000);
    try {
      const reply = await client.ask(chat, text, controller.signal);
      if (keys.some(k => reply.includes(k))) throw new BotError("The answer contained a private key and was withheld.");
      console.log(reply.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""));
    } finally { clearTimeout(timer); }
  };
  try {
    if (question !== undefined) await ask(question);
    else {
      const input = createInterface({ input: process.stdin, terminal: false, signal: controller.signal });
      try {
        for await (const line of input) {
          if (line === "/exit" || controller.signal.aborted) break;
          if (line.trim()) await ask(line);
        }
      } finally { input.close(); process.stdin.pause(); }
    }
    return controller.signal.aborted ? 130 : 0;
  } catch (error) {
    console.error(late ? "The agent did not answer within three minutes." : error instanceof BotError ? error.message : unavailable);
    return controller.signal.aborted && !late ? 130 : 1;
  } finally {
    client?.close();
    for (const name of signals) process.off(name, stop);
  }
}
