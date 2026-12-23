import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotFailure } from "../contract.js";
import { byItself, decisions, quoteBody, undecided, waiting } from "./asks.js";
import { Interrupted, Ui, type Line, type Status } from "./pages.js";
import { Talk } from "./talk.js";
import { askOf, CONFIG, Desk, PASS, quoteOf } from "./testing/desk.js";
import { Seat } from "./testing/person.js";
import type { App } from "./yes.js";

// A person needs time to read, and the passphrase is slow on purpose.
vi.setConfig({ testTimeout: 60_000 });

let desk: Desk;
let seat: Seat;
let ui: Ui;
let app: App;
let skew: number;
function sit(columns = 70, rows = 24): void {
  seat = new Seat(columns, rows);
  const now = () => Date.now() + skew;
  ui = new Ui(seat.port, (): Status => app.status, now);
  app = { ui, now, log: vi.fn(), talk: new Talk(desk.client, 2_000), config: CONFIG, home: null as never, replace: null as never,
    status: { wallet: "saved", risk: "At risk 0.00 USDC of 2.00 USDC", canStop: true } };
}
beforeEach(() => { skew = 0; desk = new Desk(); sit(); });
afterEach(() => ui.close());
const put = (...ids: string[]) => {
  desk.asks = ids.map((id) => askOf(id));
  for (const id of ids) desk.quotes[id] = [quoteOf(id)];
};

describe("a request", () => {
  it.each([[46, 30], [60, 18], [84, 24]])("keeps all 44 characters of an address together at %i by %i", async (columns, rows) => {
    ui.close();
    sit(columns, rows);
    const address = "A".repeat(43) + "Z";
    put("7");
    desk.quotes["7"] = [quoteOf("7", { lines: [{ label: "Worker", value: address }] })];
    const done = decisions(app);
    await seat.see("Pay for order 7");
    expect(seat.prose).toContain(`Worker ${address}`);
    await seat.choose("n");
    await seat.see("You said no");
    await seat.choose(" ");
    await done;
    expect(desk.log).toEqual(["quote 7", "no 7"]);
  });

  it("shows what, to whom, the exact amounts, what can be lost and until when, with No marked", async () => {
    put("7");
    // Stay inside the four-minute bucket even when the first paint takes less than a millisecond.
    desk.quotes["7"] = [quoteOf("7", { expiresAt: Date.now() + 270_000 })];
    desk.asks[0]!.reason = "The delivery looks good to me.";
    const done = decisions(app);
    await seat.see("1 of 1: Pay for order 7");
    expect(seat.glass.picked()).toBe("> N  No");
    for (const words of ["seller cGfHiC...QPizuN", "Price 1.00 USDC", "Total 1.00 USDC and 0.0021 SOL", "Paid by the bot's wallet",
      "A payment is final.", "The bot says: The delivery looks good to me."]) expect(seat.prose).toContain(words);
    // Five minutes in the very millisecond the quote was made, four after it.
    expect(seat.prose).toMatch(/Valid for [45] minutes/);
    await seat.choose("\r");
    // What the no leads to stands there until a key is pressed.
    await seat.see("You said no");
    expect(seat.prose).toContain("Order 7 Nothing was sent.");
    await seat.choose(" ");
    await done;
    expect(desk.log).toEqual(["quote 7", "no 7"]);
    expect(desk.secrets.size).toBe(0);
  });
  it("sends a yes only with the passphrase, under the same figures again, and exactly the quote that was shown", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes. Nothing is sent without it.");
    expect(seat.prose).toContain("1. Pay for order 7, to seller cGfHiC...QPizuN: 1.00 USDC and 0.0021 SOL");
    expect(seat.prose).toContain("Together at most 1.00 USDC and 0.0021 SOL from the bot's wallet.");
    expect(desk.log).toEqual(["quote 7"]);
    await seat.enter("not the passphrase");
    await seat.see("That is not your passphrase. Nothing was sent.");
    expect(desk.log).toEqual(["quote 7"]);
    // The part that asked knows what comes next. Its sentence is the strongest line, and the last one but the end.
    desk.outcomes["7"] = "The bot has the job.";
    desk.nexts["7"] = "Write to your bot now: Go on with the job.";
    await seat.enter(PASS);
    await seat.see("Pay for order 7 The bot has the job. Write to your bot now: Go on with the job. Then close this window.");
    // An outcome can end with a link that is longer than a row. What comes next begins a row of its own.
    expect(seat.text.split("\n").map((row) => row.trim())).toEqual(expect.arrayContaining(["The bot has the job.", "Write to your bot now: Go on with the job."]));
    const strong = seat.glass.strong();
    expect(strong.at(-1)).toContain("Write to your bot now: Go on with the job.");
    await seat.choose(" ");
    await done;
    expect(desk.log).toEqual(["quote 7", "yes 7 q-7"]);
    expect(seat.raw).not.toContain(PASS);
  });
  it("sends nothing when the person goes back from the passphrase, or later", async () => {
    put("1", "2");
    const done = decisions(app);
    await seat.see("1 of 2");
    await seat.choose("l");
    await seat.see("2 of 2");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.enter();
    await done;
    expect(desk.log).toEqual(["quote 1", "quote 2"]);
    expect(desk.asks.map((ask) => ask.state)).toEqual(["open", "open"]);
  });
});

describe("several yeses", () => {
  it("are collected, shown again each in a line with one sum per currency and wallet, and sent with one passphrase", async () => {
    put("1", "2", "3");
    desk.quotes["2"] = [quoteOf("2", { paidBy: "owner", heading: "Send your bot money", total: "5.00 USDC", costs: [{ asset: "USDC", units: "5000000" }] })];
    const done = decisions(app);
    await seat.see("1 of 3"); await seat.choose("y");
    await seat.see("2 of 3"); await seat.choose("y");
    await seat.see("3 of 3"); await seat.choose("y");
    await seat.see("Your yes to 3 things");
    expect(seat.prose).toContain("Together at most 2.00 USDC and 0.0042 SOL from the bot's wallet.");
    expect(seat.prose).toContain("Together at most 5.00 USDC from your wallet.");
    await seat.enter(PASS);
    await seat.see("3. Pay for order 3 Order 3 is paid. Then close this window.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 1 q-1", "yes 2 q-2", "yes 3 q-3"]);
    expect(desk.secrets.size).toBe(1);
  });
  /** One is paid by the bot, one by the owner. */
  const twoPayers = (): void => {
    put("1", "2");
    desk.quotes["2"] = [quoteOf("2", { paidBy: "owner", heading: "Send your bot money", lines: [{ label: "To", value: "the bot's wallet" }], total: "5.00 USDC and 0.000005 SOL",
      costs: [{ asset: "USDC", units: "5000000" }, { asset: "SOL", units: "5000" }] })];
  };
  it.each([[84, 24], [70, 24]])("name in every line the wallet that pays when they are paid by different ones, in %i x %i", async (columns, rows) => {
    ui.close();
    sit(columns, rows);
    twoPayers();
    const done = decisions(app);
    await seat.see("1 of 2"); await seat.choose("y");
    await seat.see("2 of 2"); await seat.choose("y");
    await seat.see("Your yes to 2 things");
    const lines = seat.prose;
    expect(lines).toContain("1. Pay for order 1, to seller cGfHiC...QPizuN: 1.00 USDC and 0.0021 SOL, from the bot's wallet");
    expect(lines).toContain("2. Send your bot money, to the bot's wallet: 5.00 USDC and 0.000005 SOL, from your wallet");
    expect(lines).toContain("Together at most 1.00 USDC and 0.0021 SOL from the bot's wallet.");
    expect(lines).toContain("Together at most 5.00 USDC and 0.000005 SOL from your wallet.");
    await seat.enter(PASS);
    await seat.see("Order 2 is paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 1 q-1", "yes 2 q-2"]);
  });
  it("get a passphrase each where the window holds only one of them, and each names its wallet", async () => {
    ui.close();
    sit(60, 18);
    twoPayers();
    const done = decisions(app);
    await seat.see("1 of 2"); await seat.choose("y");
    await seat.see("2 of 2"); await seat.choose("y");
    await seat.see("Together at most 1.00 USDC and 0.0021 SOL from the bot's wallet.");
    expect(seat.prose).not.toContain("your wallet");
    await seat.enter(PASS);
    await seat.see("Order 1 is paid.");
    await seat.choose(" ");
    await seat.see("Together at most 5.00 USDC and 0.000005 SOL from your wallet.");
    await seat.enter(PASS);
    await seat.see("Order 2 is paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 1 q-1", "yes 2 q-2"]);
  });
  it("name the wallet once, in the sum, when it is the same for all", async () => {
    put("1", "2");
    const done = decisions(app);
    await seat.see("1 of 2"); await seat.choose("y");
    await seat.see("2 of 2"); await seat.choose("y");
    await seat.see("Your yes to 2 things");
    expect(seat.prose.match(/from the bot's wallet/g)).toHaveLength(1);
    expect(seat.prose).not.toContain("from your wallet");
    await seat.enter();
    await done;
  });
  it("never hides a line above the passphrase, however many there are, also in the smallest window", async () => {
    ui.close();
    sit(60, 18);
    const ids = Array.from({ length: 9 }, (_, index) => String(index + 1));
    put(...ids);
    const done = decisions(app);
    const listed: string[] = [];
    for (let guard = 0; guard < 40 && desk.log.filter((line) => line.startsWith("yes")).length < ids.length; guard += 1) {
      await seat.see(/Mark yes|Type your passphrase|Press any key/);
      if (seat.prose.includes("Type your passphrase")) {
        expect(seat.prose).not.toContain("too small");
        listed.push(...[...seat.text.matchAll(/Pay for order (\d)/g)].map((match) => match[1]!));
        await seat.enter(PASS);
        await seat.see("is paid.");
        await seat.choose(" ");
      } else {
        for (let part = 0; part < 6; part += 1) seat.send(" ");
        await seat.choose("y");
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    await done;
    expect(listed).toEqual(ids);
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(ids.map((id) => `yes ${id} q-${id}`));
  });
});

describe("a no to a payment", () => {
  const WAYS = [{ choice: "turn_down", label: "Turn it down, the money comes back" }, { choice: "changes", label: "Ask for changes", question: "What is missing? The worker and everybody else can read it." }];
  const HOUR = 3_600_000;
  /** A payment with its two other ways out, and what each of them opens. */
  const pay = (id: string): void => {
    desk.asks.push(askOf(id, { subject: `order-${id}`, title: `Pay for order ${id}`, until: Date.now() + 20 * HOUR }));
    desk.quotes[id] = [quoteOf(id, { instead: WAYS })];
  };
  beforeEach(() => {
    desk.asks = [];
    pay("7");
    desk.instead = (ask, choice, words) => {
      if (choice === "changes" && words.length < 10) throw new BotFailure("bad_input", "Write the reason in one or a few sentences.", "now");
      const next = askOf(`${ask.id}-${choice}`, { kind: choice as "changes", subject: ask.subject, title: `${choice === "changes" ? "Ask for changes to" : "Turn down"} order ${ask.id}`, reason: "" });
      desk.quotes[next.id] = [quoteOf(next.id, { heading: next.title, total: "0.0021 SOL", costs: [{ asset: "SOL", units: "2100000" }],
        lines: [{ label: "Your words", value: words || "none" }, { label: "Network", value: "0.0021 SOL" }] })];
      desk.outcomes[next.id] = choice === "changes" ? "The worker reads your words." : "The money comes back after 72 hours when nobody disputes it.";
      return next;
    };
  });
  const no = async (): Promise<void> => {
    await seat.see("Mark yes");
    await seat.choose("n");
    await seat.see("You said no");
    expect(seat.prose).toContain("Nothing is paid now. Without another decision 1.00 USDC is paid by itself on Dec 23, 14:00 UTC.");
  };

  it.each([[84, 24], [60, 18], [46, 30]])("goes to a turn-down with its quote and its passphrase at once, in %i x %i", async (columns, rows) => {
    ui.close();
    sit(columns, rows);
    const done = decisions(app);
    await no();
    expect(seat.glass.picked()).toBe("> 3  Decide later");
    expect(seat.prose).toContain("1 Turn it down, the money comes back");
    await seat.choose("1");
    // Its own request, without the list in between.
    await seat.see("Turn down order 7");
    await seat.see("Yes, your passphrase comes next");
    await seat.choose("y");
    await seat.see("1. Turn down order 7: 0.0021 SOL");
    await seat.enter(PASS);
    await seat.see("The money comes back after 72 hours when nobody disputes it. Then close this window.");
    await seat.choose(" ");
    await done;
    expect(desk.log).toEqual(["quote 7", "no 7", "instead 7 turn_down ", "quote 7-turn_down", "yes 7-turn_down q-7-turn_down"]);
    expect(seat.raw).not.toContain("too small");
  });

  it("asks for one line where the way out needs one, keeps it when it does not do, and shows it above the passphrase page", async () => {
    const done = decisions(app);
    await no();
    await seat.choose("2");
    await seat.see("What is missing? The worker and everybody else can read it.");
    await seat.enter("Short");
    await seat.see("Write the reason in one or a few sentences.");
    expect(seat.prose).toContain("Your words: Short_");
    await seat.enter("er lines, please, and three of them.");
    await seat.see("Ask for changes to order 7");
    expect(seat.prose).toContain("Your words Shorter lines, please, and three of them.");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.enter(PASS);
    await seat.see("The worker reads your words.");
    await seat.choose(" ");
    await done;
    expect(desk.log).toContain("instead 7 changes Shorter lines, please, and three of them.");
    expect(desk.log.at(-1)).toBe("yes 7-changes q-7-changes");
  });

  it("stays open when the owner decides later, and is looked at again from there", async () => {
    const done = decisions(app);
    await no();
    await seat.choose("3");
    await done;
    expect(undecided(desk.asks, Date.now()).map(byItself)).toEqual([expect.stringMatching(/^Pay for order 7: paid by itself on [A-Z][a-z]{2} \d+, \d\d:\d\d UTC$/)]);
    // After its time there is nothing left to choose.
    expect(undecided(desk.asks, Date.now() + 21 * HOUR)).toEqual([]);
    const again = decisions(app);
    await seat.see("You said no");
    await seat.choose("1");
    await seat.see("Yes, your passphrase comes next");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.enter(PASS);
    await seat.see("The money comes back");
    await seat.choose(" ");
    await again;
    expect(undecided(desk.asks, Date.now())).toEqual([]);
  });

  it("does the same for each no of several, and the marks of the others wait for their own passphrase", async () => {
    desk.asks = [askOf("1")];
    desk.quotes["1"] = [quoteOf("1")];
    pay("2");
    pay("3");
    const done = decisions(app);
    await seat.see("1 of 3: ");
    await seat.choose("y");
    await seat.see("2 of 3: ");
    await no();
    await seat.choose("1");
    await seat.see("Turn down order 2");
    await seat.see("Yes, your passphrase comes next");
    await seat.choose("y");
    await seat.see("1. Turn down order 2");
    expect(seat.prose).not.toContain("Pay for order 1");
    await seat.enter(PASS);
    await seat.see("The money comes back");
    // Another one waits behind it, so nobody is sent away.
    expect(seat.prose).not.toContain("Then close this window.");
    await seat.choose(" ");
    await seat.see("3 of 3: ");
    await no();
    await seat.choose("3");
    await seat.see("1. Pay for order 1");
    await seat.enter(PASS);
    await seat.see("Order 1 is paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 2-turn_down q-2-turn_down", "yes 1 q-1"]);
    expect(undecided(desk.asks, Date.now()).map(({ id }) => id)).toEqual(["3"]);
  });
});

describe("one delivery is one question, and the last wish counts", () => {
  const TITLES = { pay: "Pay for a haiku", changes: "Ask for changes to a haiku", turn_down: "Turn down a haiku" } as const;
  const until = Date.now() + 20 * 3_600_000;
  /** The bot asks for something about the delivery. An older version left the question before it open. */
  const wish = (kind: keyof typeof TITLES, closes = true): string => {
    for (const ask of desk.asks) if (closes && ask.subject === "order-7" && ask.state === "open") Object.assign(ask, { state: "replaced", outcome: `The question is now: ${TITLES[kind]}.` });
    const id = `${kind}-${desk.asks.length}`;
    desk.asks.push(askOf(id, { kind, subject: "order-7", title: TITLES[kind], until, openedAt: desk.asks.length + 1 }));
    desk.quotes[id] = [quoteOf(id, { heading: TITLES[kind], ...(kind !== "pay" && { lines: [{ label: "Network", value: "0.0021 SOL" }], total: "0.0021 SOL", costs: [{ asset: "SOL", units: "2100000" }] }) })];
    desk.outcomes[id] = kind === "pay" ? "The worker is paid." : "Nothing was paid.";
    return id;
  };
  beforeEach(() => {
    desk.asks = [];
    wish("pay");
  });

  it("shows the new question from its first line when it changes under the reader", async () => {
    const done = decisions(app);
    await seat.see("1 of 1: Pay for a haiku Yes pays 1.00 USDC to seller cGfHiC...QPizuN.");
    wish("turn_down");
    await seat.see("1 of 1: Turn down a haiku The question has changed. Yes turns it down. Nothing is paid now.");
    expect(seat.glass.picked()).toBe("> N  No");
    expect(seat.text).toMatch(/Undecided +it is paid by itself on [A-Z][a-z]{2} \d+, \d\d:\d\d UTC/);
    await seat.choose("y");
    await seat.see("1. Turn down a haiku: 0.0021 SOL");
    await seat.enter(PASS);
    await seat.see("Nothing was paid. Then close this window.");
    await seat.choose(" ");
    await done;
    expect(desk.log).toEqual(["quote pay-0", "quote turn_down-1", "yes turn_down-1 q-turn_down-1"]);
  });
  it("throws away a passphrase that was typed for the question before, and the Return after it counts for nothing", async () => {
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("1. Pay for a haiku, to seller");
    await seat.type(PASS);
    wish("turn_down");
    await seat.see("The question has changed. Yes turns it down.");
    seat.send("\r");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(seat.prose).toContain("1 of 1: Turn down a haiku");
    expect(desk.log).toEqual(["quote pay-0", "quote turn_down-1"]);
    expect(desk.secrets.size).toBe(0);
    await seat.choose("y");
    await seat.see("1. Turn down a haiku: 0.0021 SOL");
    expect(seat.text).toContain("Nothing typed yet.");
    await seat.enter(PASS);
    await seat.see("Nothing was paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes turn_down-1 q-turn_down-1"]);
  });
  it("sends nothing when the question changed in the moment of the yes", async () => {
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("1. Pay for a haiku");
    desk.before = (method) => {
      if (method !== "asks.approve") return;
      desk.before = () => undefined;
      wish("changes");
    };
    await seat.enter(PASS);
    await seat.see("1 of 1: Ask for changes to a haiku The question has changed. Yes sends it back. Nothing is paid now.");
    expect(desk.log).toEqual(["quote pay-0", "quote changes-1"]);
    await seat.choose("l");
    await done;
  });
  it("keeps the other marks and asks for one passphrase for all of them", async () => {
    desk.asks.unshift(askOf("1"));
    desk.quotes["1"] = [quoteOf("1")];
    const done = decisions(app);
    await seat.see("1 of 2: "); await seat.choose("y");
    await seat.see("2 of 2: "); await seat.choose("y");
    await seat.see("Your yes to 2 things");
    await seat.type("four plain");
    const next = wish("turn_down");
    await seat.see("The question has changed. Yes turns it down.");
    await seat.choose("y");
    await seat.see("Your yes to 2 things");
    expect(seat.prose).toMatch(/1\. Pay for order 1.* 2\. Turn down a haiku/);
    await seat.enter(PASS);
    await seat.see("Nothing was paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 1 q-1", `yes ${next} q-${next}`]);
  });
  it("never offers two for one delivery, also when the state still holds such a pair", async () => {
    const next = wish("turn_down", false);
    desk.asks.push(askOf("8", { openedAt: 9 }));
    desk.quotes["8"] = [quoteOf("8")];
    expect(waiting(desk.asks).map(({ id }) => id)).toEqual([next, "8"]);
    const done = decisions(app);
    await seat.see("1 of 2: Turn down a haiku Yes turns it down."); await seat.choose("y");
    await seat.see("2 of 2: Pay for order 8"); await seat.choose("y");
    await seat.see("Your yes to 2 things");
    expect(seat.prose).not.toContain("Pay for a haiku");
    await seat.enter(PASS);
    await seat.see("Order 8 is paid.");
    await seat.choose(" ");
    await done;
    expect(seat.raw).not.toContain("The question has changed.");
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual([`yes ${next} q-${next}`, "yes 8 q-8"]);
  });
  it("goes on with the question that the background part answers with in the place of the one on the screen", async () => {
    // There the id of a replaced question leads to the new one: its quote comes back, and a yes to the old one sends nothing.
    const lead = (method: string, params: Record<string, unknown>) => {
      if (method !== "asks.quote" && method !== "asks.approve") return;
      const old = desk.asks.find((ask) => ask.id === params.id)!;
      if (old.state === "replaced") params.id = desk.asks.filter((ask) => ask.subject === old.subject && ask.state === "open").at(-1)!.id;
    };
    desk.before = (method, params) => {
      if (method === "asks.approve" && desk.asks.length === 1) wish("changes");
      lead(method, params);
    };
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("1. Pay for a haiku");
    await seat.enter(PASS);
    await seat.see("Ask for changes to a haiku The question has changed. Yes sends it back.");
    expect(seat.prose).not.toContain("This changed.");
    await seat.choose("n");
    await seat.see("You said no");
    await seat.choose(" ");
    await done;
    // The no went to the question that was on the screen.
    expect(desk.log.filter((line) => /^(yes|no)/.test(line))).toEqual(["no changes-1"]);
  });
  it("does not take a no for the new question that was meant for the one before", async () => {
    const done = decisions(app);
    await seat.see("Mark yes");
    desk.before = (method) => {
      if (method !== "asks.decline") return;
      desk.before = () => undefined;
      wish("turn_down");
    };
    await seat.choose("n");
    await seat.see("Turn down a haiku The question has changed. Yes turns it down.");
    expect(desk.log.filter((line) => line.startsWith("no"))).toEqual([]);
    await seat.choose("l");
    await done;
  });
  it("stands once on the first page after several no's to one delivery", () => {
    const ways = [{ choice: "pay", label: "Pay for it after all" }];
    const no = (id: string, openedAt: number, subject = "order-7") => askOf(id, { kind: "turn_down", subject, openedAt, state: "declined", instead: ways });
    expect(undecided([no("1", 1), no("2", 2), no("3", 2), no("4", 3, "order-8")], Date.now()).map(({ id }) => id)).toEqual(["3", "4"]);
  });
  it("says how a question ended that nothing took the place of", async () => {
    const done = decisions(app);
    await seat.see("Mark yes");
    Object.assign(desk.asks[0]!, { state: "replaced", outcome: "The order is over." });
    await seat.see("This is over Pay for a haiku The order is over.");
    await seat.choose(" ");
    await done;
    expect(desk.log).toEqual(["quote pay-0", "quote pay-0"]);
  });
  it("counts for a question that was opened right after a no as well", async () => {
    desk.instead = () => {
      const id = wish("turn_down");
      return desk.asks.splice(desk.asks.findIndex((ask) => ask.id === id), 1)[0]!;
    };
    desk.quotes["pay-0"]![0]!.instead = [{ choice: "turn_down", label: "Turn it down" }];
    const done = decisions(app);
    await seat.see("Mark yes"); await seat.choose("n");
    await seat.see("You said no"); await seat.choose("1");
    await seat.see("Yes, your passphrase comes next");
    wish("changes");
    await seat.see("Ask for changes to a haiku The question has changed. Yes sends it back.");
    await seat.choose("l");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual([]);
  });

  it.each([
    ["pay", "Yes pays 1.00 USDC to seller cGfHiC...QPizuN."], ["changes", "Yes sends it back. Nothing is paid now."], ["turn_down", "Yes turns it down. Nothing is paid now."],
  ] as const)("says first what a yes to %s does with the money, and always when it is paid by itself", (kind, first) => {
    const lines = (quote = quoteOf("1")) => quoteBody(askOf("1", { kind, until: Date.UTC(2026, 11, 23, 14) }), quote, null, 0).map((line) => typeof line === "string" ? { text: line } : line) as Line[];
    expect(lines()[0]).toEqual({ text: first, tone: "strong" });
    expect(lines().map(({ text }) => text)).toContain("Undecided      it is paid by itself on Dec 23, 14:00 UTC");
    // The part that asked says it in its own line: once is enough.
    const said = lines(quoteOf("1", { lines: [{ label: "To", value: "seller cGfHiC...QPizuN" }, { label: "Without a decision", value: "1.00 USDC is paid by itself on Dec 23, 14:00 UTC" }] }));
    expect(said.filter(({ text }) => text.includes("paid by itself"))).toHaveLength(1);
    expect(said[0]!.text).toBe(first);
  });
});

describe("whose words a text is", () => {
  it.each([
    ["claim", undefined, "Written by somebody on the marketplace:"], ["post", undefined, "Written by your bot. Everybody will be able to read it:"],
    ["offer", "bot", "Written by your bot. Everybody will be able to read it:"], ["post", "other", "Written by somebody on the marketplace:"],
  ] as const)("a request to %s, said by %s", (kind, textBy, words) => {
    const body = quoteBody(askOf("1", { kind }), quoteOf("1", { text: "Ten names.", ...(textBy && { textBy }) }), null, 0);
    expect(body).toContainEqual({ text: words, tone: "strong" });
  });
});

describe("no yes to a quote that was only partly seen", () => {
  const story = Array.from({ length: 40 }, (_, index) => `Paragraph ${index + 1} of the text.`).join("\n\n");
  /** Goes on to the last part, and says how many there are. */
  const readOn = async (): Promise<number> => {
    const parts = Number(/\(1\/(\d+)\)/.exec(seat.text)![1]);
    for (let part = 2; part <= parts; part += 1) {
      await seat.choose(" ");
      await seat.see(`(${part}/${parts})`);
    }
    return parts;
  };
  beforeEach(() => {
    put("7");
    desk.quotes["7"] = [quoteOf("7", { text: story })];
  });

  it.each([[84, 24], [70, 24], [60, 18]])("shows a long one in pages, and takes the passphrase only after the last, in %i x %i", async (columns, rows) => {
    ui.close();
    sit(columns, rows);
    const done = decisions(app);
    await seat.see("Pay for order 7 (1/");
    await seat.choose("y");
    await seat.see("Read all of it first.");
    expect(await readOn()).toBeGreaterThan(2);
    expect(seat.prose).toContain("Paragraph 40 of the text.");
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes.");
    // Whose words they are can be seen on every part, not only on the one with the heading.
    expect(seat.raw).toContain("| Paragraph 40 of the text.");
    // What, to whom, the total and who pays, right above the line of typing, on one page.
    expect(seat.prose).toContain("1. Pay for order 7, to seller cGfHiC...QPizuN: 1.00 USDC and 0.0021 SOL");
    expect(seat.prose).toContain("Together at most 1.00 USDC and 0.0021 SOL from the bot's wallet.");
    await seat.enter(PASS);
    await seat.see("is paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log).toEqual(["quote 7", "yes 7 q-7"]);
  });
  it("shows the longest words for the public whole, and takes the yes only after their end", async () => {
    // As long as the wallet service takes them.
    const reason = `${"The logo has no name in it. ".repeat(70)}These are the last words.`;
    desk.asks[0]!.kind = "changes";
    desk.quotes["7"] = [quoteOf("7", { heading: "Ask for changes to order 7", lines: [{ label: "Your words", value: `${reason} (Everybody can read this.)` }] })];
    const done = decisions(app);
    await seat.see("Ask for changes to order 7 (1/");
    expect(seat.prose).not.toContain("These are the last words.");
    await seat.choose("y");
    await seat.see("Read all of it first.");
    let read = seat.prose;
    const parts = Number(/\(1\/(\d+)\)/.exec(seat.text)![1]);
    for (let part = 2; part <= parts; part += 1) {
      await seat.choose(" ");
      await seat.see(`(${part}/${parts})`);
      read += seat.prose;
    }
    expect(read).toContain("These are the last words. (Everybody can read this.)");
    await seat.choose("n");
    await seat.see("You said no");
    await seat.choose(" ");
    await done;
  });
  it("says so when the window cannot show a sign of the text or of a name", () => {
    const body = (more: Parameters<typeof quoteOf>[1]) => quoteBody(desk.asks[0]!, quoteOf("7", more), null, Date.now()).map((line) => typeof line === "string" ? line : line.text).join("\n");
    const words = "This window shows English letters only. A question mark can stand for another sign.";
    expect(body({ text: "Нарисуйте логотип." })).toContain(words);
    expect(body({ lines: [{ label: "To", value: 'the provider of "茶"' }] })).toContain(words);
    expect(body({ text: "Draw a logo for the café. Is that clear?" })).not.toContain(words);
  });
  it("begins again at the first page when the window changes in the middle of it", async () => {
    const done = decisions(app);
    await seat.see("Pay for order 7 (1/");
    await readOn();
    seat.resize(84, 24);
    expect(seat.text).toContain("(1/");
    seat.send("y");
    await seat.see("Read all of it first.");
    await readOn();
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes.");
    await seat.enter();
    await done;
    expect(desk.log).toEqual(["quote 7"]);
  });
  it("begins again at the first page when the window changes under the passphrase, and nothing typed so far counts", async () => {
    const done = decisions(app);
    await seat.see("Pay for order 7 (1/");
    await readOn();
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes.");
    await seat.type(PASS);
    seat.resize(60, 18);
    await seat.see("The window changed its size. Nothing was sent. Please read this again from its first part.");
    expect(seat.text).toContain("(1/");
    // The Return of somebody who did not look up takes "No" only once the page stood there for a moment.
    seat.send("\r");
    await seat.choose("y");
    await seat.see("Read all of it first.");
    expect(desk.log.filter((line) => !line.startsWith("quote"))).toEqual([]);
    expect(desk.secrets.size).toBe(0);
    await readOn();
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes.");
    expect(seat.text).toContain("Nothing typed yet.");
    await seat.enter(PASS);
    await seat.see("is paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 7 q-7"]);
  });
  it("keeps a short one and its passphrase when the window changes: all of it is on the page again", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes.");
    await seat.type(PASS.slice(0, 9));
    seat.resize(84, 24);
    await seat.see("9 letters typed.");
    expect(seat.prose).toContain("1. Pay for order 7, to seller cGfHiC...QPizuN: 1.00 USDC and 0.0021 SOL");
    await seat.enter(PASS.slice(9));
    await seat.see("is paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log).toEqual(["quote 7", "yes 7 q-7"]);
  });
  it("looks again only at the long ones of several, and the others stay marked", async () => {
    put("1", "2");
    desk.quotes["2"] = [quoteOf("2", { text: story })];
    const done = decisions(app);
    await seat.see("1 of 2"); await seat.choose("y");
    await seat.see("2 of 2"); await readOn(); await seat.choose("y");
    await seat.see("Your yes to 2 things");
    await seat.type("half");
    seat.resize(84, 24);
    await seat.see("The window changed its size.");
    expect(seat.text).toContain("Pay for order 2 (1/");
    await readOn();
    await seat.choose("y");
    await seat.see("Your yes to 2 things");
    await seat.enter(PASS);
    await seat.see("Order 2 is paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 1 q-1", "yes 2 q-2"]);
  });
  it.each([[59, 24], [70, 17]])("offers no yes at %i x %i, says how to enlarge, and goes on by itself", async (columns, rows) => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    seat.resize(columns, rows);
    expect(seat.prose).toContain(`This window is too small: ${columns} x ${rows}. It needs 60 x 18 letters or more. Make the window larger or its letters smaller (Ctrl and -).`);
    expect(seat.prose).not.toContain("Mark yes");
    await seat.choose("y");
    seat.resize(70, 24);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase to say yes.");
    seat.resize(columns, rows);
    await seat.enter(PASS);
    expect(seat.prose).toContain("too small");
    seat.resize(70, 24);
    await seat.see("Nothing typed yet.");
    expect(desk.log).toEqual(["quote 7"]);
    await seat.enter();
    await done;
  });
});

describe("a quote that is not the one that was shown", () => {
  it("is made again when it runs out on the page, without a word when nothing else changed", async () => {
    put("7");
    desk.quotes["7"] = [quoteOf("7", { quoteId: "old", expiresAt: Date.now() + 1_500 }), quoteOf("7", { quoteId: "new" })];
    const done = decisions(app);
    await seat.see("Mark yes");
    await vi.waitFor(() => expect(desk.log).toEqual(["quote 7", "quote 7"]), { timeout: 4_000 });
    await seat.see("Valid for 4 minutes");
    expect(seat.prose).not.toContain("This changed");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.enter(PASS);
    await seat.see("is paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log.at(-1)).toBe("yes 7 new");
  });
  it("is shown again with a warning when its price changed, and the earlier yes does not count", async () => {
    put("7");
    desk.quotes["7"] = [quoteOf("7", { quoteId: "old", expiresAt: Date.now() + 60_000 }),
      quoteOf("7", { quoteId: "dear", total: "9.00 USDC", costs: [{ asset: "USDC", units: "9000000" }], fingerprint: "other" })];
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    // Less than 90 seconds were left, so it was looked at once more before the passphrase.
    await seat.see("This changed. Nothing was sent. Please look again.");
    expect(seat.prose).toContain("Total 9.00 USDC");
    expect(seat.glass.picked()).toBe("> N  No");
    await seat.choose("n");
    await seat.see("You said no");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual([]);
  });
  it("gets the same yes when only its number and a balance beside it are new, once", async () => {
    put("1", "2");
    const purse = (value: string) => ({ lines: [{ label: "To", value: "seller cGfHiC...QPizuN" }, { label: "Bot's wallet", value }] });
    desk.quotes["2"] = [quoteOf("2", purse("12.00 USDC")), quoteOf("2", { quoteId: "fresh", ...purse("11.00 USDC") })];
    // The first yes takes money out of the same wallet, so the quote of the second one is void.
    desk.before = (method, params) => { if (method === "asks.approve" && params.id === "2" && desk.asks[1]!.quoteId === "q-2") desk.asks[1]!.quoteId = "void"; };
    const done = decisions(app);
    await seat.see("1 of 2"); await seat.choose("y");
    await seat.see("2 of 2"); await seat.choose("y");
    await seat.see("Your yes to 2 things");
    await seat.enter(PASS);
    await seat.see("2. Pay for order 2 Order 2 is paid. Then close this window.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 1 q-1", "yes 2 fresh"]);
    expect(desk.secrets.size).toBe(1);
  });
  it.each([["To", "seller Hx9v2W...k3PzQd"], ["Price", "1.50 USDC"], ["A line of tomorrow", "new"]])("is shown again when its line %s is another one, whatever its fingerprint says", async (label, value) => {
    put("7");
    const lines = [{ label: "To", value: "seller cGfHiC...QPizuN" }, { label: "Price", value: "1.00 USDC" }, { label: "A line of tomorrow", value: "old" }];
    desk.quotes["7"] = [quoteOf("7", { lines }), quoteOf("7", { quoteId: "fresh", lines: lines.map((line) => line.label === label ? { label, value } : line) })];
    desk.before = (method) => { if (method === "asks.approve" && desk.asks[0]!.quoteId === "q-7") desk.asks[0]!.quoteId = "void"; };
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.enter(PASS);
    await seat.see("This changed. Nothing was sent. Please look again.");
    expect(seat.prose).toContain(`${label} ${value}`.replace("A line of tomorrow", "A line of tomorrow:"));
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual([]);
    await seat.choose("l");
    await done;
  });
  it("is not sent when it changes while the passphrase is typed", async () => {
    put("7");
    desk.quotes["7"] = [quoteOf("7"), quoteOf("7", { quoteId: "newer", total: "2.00 USDC", fingerprint: "other" })];
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    desk.asks[0]!.quoteId = "somebody made a new one";
    await seat.enter(PASS);
    await seat.see("This changed. Nothing was sent. Please look again.");
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual([]);
    await seat.choose("l");
    await done;
  });
  it("says so when the request is over", async () => {
    put("7");
    Object.assign(desk.asks[0]!, { state: "open" });
    desk.before = (method) => { if (method === "asks.quote") Object.assign(desk.asks[0]!, { state: "gone", outcome: "Somebody else took this job." }); };
    const done = decisions(app);
    await seat.see("Somebody else took this job.");
    await seat.choose(" ");
    await done;
  });
  it("says that it was not sent when the wallet refuses the yes, and goes on to the way out", async () => {
    put("7");
    let poor = false;
    desk.before = (method) => {
      if (method === "asks.approve") poor = true;
      if (poor && (method === "asks.approve" || method === "asks.quote")) throw new BotFailure("low_money", "The bot's wallet does not have enough for this.", "later");
    };
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.enter(PASS);
    await seat.see("Not sent Pay for order 7 The bot's wallet does not have enough for this. You see it again next.");
    expect(seat.prose).not.toContain("Done");
    await seat.choose(" ");
    await seat.see("There are no exact figures now, so there is no yes.");
    expect(seat.prose).toContain("Send money to your bot first");
    // The money is there again.
    poor = false;
    await seat.choose("a");
    await seat.see("This was not sent. Please look again.");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.enter(PASS).then(() => { desk.before = () => undefined; });
    await seat.see("Done Pay for order 7 Order 7 is paid. Then close this window.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 7 q-7"]);
  });
  it("does not say Done over a yes that did not go through", async () => {
    put("7");
    desk.ends["7"] = "failed";
    desk.outcomes["7"] = "The job was not taken. Nothing was spent.";
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.enter(PASS);
    await seat.see("It did not go through Pay for order 7 The job was not taken. Nothing was spent. You can close this window.");
    await seat.choose(" ");
    await done;
  });
  it("says of two yeses that not all of them went through, and which one did", async () => {
    put("1", "2");
    desk.ends["2"] = "gone";
    desk.outcomes["2"] = "Somebody else has the job by now. Nothing was sent.";
    const done = decisions(app);
    for (const at of [1, 2]) {
      await seat.see(`${at} of 2`);
      await seat.see("Mark yes");
      await seat.choose("y");
    }
    await seat.see("Type your passphrase to say yes to all 2.");
    await seat.enter(PASS);
    await seat.see("Not all of them went through 1. Pay for order 1 Order 1 is paid. 2. Pay for order 2 Somebody else has the job by now. Nothing was sent. You can close this window.");
    await seat.choose(" ");
    await done;
  });
  it("says that a yes did not arrive when the background part never got it, and asks for it again", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    desk.before = (method) => { if (method === "asks.approve") throw new BotFailure("starting", "AgenC stopped in the middle of this. Ask for the status.", "later"); };
    await seat.enter(PASS);
    await seat.see("Not sent Pay for order 7 Your yes did not arrive. Nothing was sent. You see it again next.", 20_000);
    desk.before = () => undefined;
    await seat.choose(" ");
    await seat.see("This was not sent. Please look again.");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.enter(PASS);
    await seat.see("Done Pay for order 7 Order 7 is paid. Then close this window.");
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 7 q-7"]);
  });
  it("says that nobody knows yet how a yes ended, and does not send it again", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    desk.ends["7"] = "unknown";
    await seat.enter(PASS);
    await seat.see("Not known yet Pay for order 7 Sent, but the answer is not here yet. AgenC looks it up by itself. It is not sent a second time. You can close this window.", 20_000);
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual(["yes 7 q-7"]);
  });
  it("says a no again when its answer was lost", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    let lost = 0;
    desk.before = (method) => { if (method === "asks.decline" && (lost += 1) === 1) throw new BotFailure("unknown_outcome", "AgenC did not answer in time.", "later"); };
    await seat.choose("n");
    await seat.see("You said no Order 7 Nothing was sent.");
    await seat.choose(" ");
    await done;
    expect(lost).toBe(2);
    expect(desk.log.filter((line) => line.startsWith("no"))).toEqual(["no 7"]);
  });
  it("offers no yes without exact figures", async () => {
    put("7");
    desk.before = (method) => { if (method === "asks.quote") throw new BotFailure("low_money", "The bot's wallet holds too little for this.", "later"); };
    const done = decisions(app);
    await seat.see("The bot's wallet holds too little for this.");
    expect(seat.prose).toContain("there is no yes");
    await seat.choose("l");
    await done;
    expect(desk.log).toEqual([]);
  });
});

describe("when something goes wrong", () => {
  it("looks up a yes whose answer was lost, and never sends it twice", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    desk.before = (method) => {
      if (method !== "asks.approve") return;
      desk.log.push("arrived");
      Object.assign(desk.asks[0]!, { state: "done", outcome: "Order 7 is paid." });
      throw new BotFailure("starting", "AgenC stopped in the middle of this. Ask for the status.", "later");
    };
    await seat.enter(PASS);
    await seat.see("Pay for order 7 Order 7 is paid.");
    await seat.choose(" ");
    await done;
    expect(desk.log).toEqual(["quote 7", "arrived"]);
  });
  it("waits for a yes that the background part is still looking up, and says how it ended", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    // The wallet service was killed under the yes. A moment later it is back and knows.
    desk.before = (method) => {
      if (method !== "asks.approve") return;
      Object.assign(desk.asks[0]!, { state: "unknown", outcome: "AgenC is finding out whether this went through. It is not sent again." });
      setTimeout(() => Object.assign(desk.asks[0]!, { state: "done", outcome: "Order 7 is paid." }), 1_500);
    };
    await seat.enter(PASS);
    await seat.see("Pay for order 7 Order 7 is paid.", 15_000);
    await seat.choose(" ");
    await done;
    expect(desk.log.filter((line) => line.startsWith("yes"))).toEqual([]);
  });
  it("waits as long as the wallet service wants after too many wrong tries", async () => {
    put("7");
    desk.waitUntil = Date.now() + 2_500;
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see(/Wait [23] seconds/);
    await seat.see("Type your passphrase", 6_000);
    await seat.enter();
    await done;
    expect(desk.secrets.size).toBe(0);
  });
  it("is over without a trace when the window closes under the passphrase", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.type(PASS);
    seat.hangUp();
    await expect(done).rejects.toBeInstanceOf(Interrupted);
    expect(desk.log).toEqual(["quote 7"]);
    expect(desk.secrets.size).toBe(0);
  });
  it("stops everything from the middle of a request", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("s");
    await expect(done).rejects.toMatchObject({ reason: "stop" });
    expect(desk.log).toEqual(["quote 7"]);
  });
  it("drops the marks of a person who went away", async () => {
    put("7");
    const done = decisions(app);
    await seat.see("Mark yes");
    await seat.choose("y");
    await seat.see("Type your passphrase");
    await seat.type(PASS);
    const left = expect(done).rejects.toMatchObject({ reason: "idle" });
    skew = 11 * 60_000;
    await left;
    expect(desk.log).toEqual(["quote 7"]);
  });
});
