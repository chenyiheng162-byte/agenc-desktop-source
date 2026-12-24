import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { workQuoteForChat } from "../src/main/market/marketWork.js";
import { workFigures } from "../src/main/market/workFigures.js";
import { ChatWorkCard, shortWorkCard } from "../src/renderer/src/components/market/ChatWorkCards.js";
import { WorkApproval } from "../src/renderer/src/components/market/MarketWorkerJobs.js";
import { waitingRows } from "../src/renderer/src/components/market/WaitingForYou.js";
import { whenWords } from "../src/renderer/src/components/market/plainWords.js";
import { exactAmount, USDC_MINT } from "../src/vendor/agenc-wallet/format.js";
import type { Money, WorkerQuote } from "../src/vendor/agenc-wallet/types.js";

const worker = "private-worker", buyer = "private-buyer", ledger = "private-ledger", claim = "private-claim";
const releaseBy = 2_000_003_600;
function sol(n: number): Money {
  return { mint: null, decimals: 9, units: String(n), lamports: String(n), usdCents: Math.round(n / 1000) / 100 };
}
function usdc(n: number): Money {
  return { mint: USDC_MINT, decimals: 6, units: String(n), lamports: String(n), usdCents: null };
}
function flow(label: string, from: string, to: string, amount: Money) {
  return { label, from, to, amount };
}

// Same split as workerJob and quoteTransfers. The SOL charge excludes the token deposit and future rent.
function take(growth: number, priority = 0, record = 733040): WorkerQuote {
  const deposit = usdc(300000), rent = sol(2303760), recordRent = sol(record), ledgerGrowth = sol(growth);
  const charge = sol(2303760 + record + growth + 5000 + priority);
  return {
    id: "work_claim", agentId: "agent_1", action: "claim", expiresAt: Date.now() + 300000, dailyRemaining: sol(10000000), charge,
    job: {
      task: "task", title: "Write one line", brief: "", request: "", criteria: [], direct: false, contest: false,
      worker, buyer, treasury: "private-treasury", selectionDeadline: null, deadline: 2000007200, reviewSeconds: 86400,
      reward: usdc(1000001), payout: usdc(950001), deposit, rent, recordRent, ledgerGrowth,
      networkFee: sol(5000 + priority), futureRent: sol(2790960), feeReserve: sol(1000000), modelBudgetCents: null,
      depositReturns: null, releaseBy: null, releaseWindow: null, expiresAt: null, resultHash: null, resultBytes: null,
      preview: null, canSubmit: false, canRelease: false,
    },
    flows: [
      flow("Network fee", worker, "Network", sol(5000)),
      ...(priority ? [flow("Priority fee", worker, "Network", sol(priority))] : []),
      ...(growth ? [flow("Token ledger rent", worker, ledger, ledgerGrowth)] : []),
      flow("Claim deposit", worker, "private-escrow", deposit),
      flow("Claim rent", worker, claim, rent),
      ...(record ? [flow("Worker record rent", worker, "private-record", recordRent)] : []),
    ],
    balances: [{ account: worker, net: sol(-Number(charge.lamports)) }],
  };
}

function settle(action: "submit" | "release", options: {
  returned?: number; held?: number; deferred?: boolean; late?: boolean; cleanup?: boolean;
  recipient?: string; direct?: boolean; deposit?: number;
}): WorkerQuote {
  const { returned = 0, held = 0, deferred = false, late = false, cleanup = false, direct = false } = options;
  const recipient = options.recipient ?? (late ? buyer : worker);
  const quote = take(0);
  const { ledgerGrowth, ...job } = quote.job;
  const submit = action === "submit";
  const deposit = usdc(options.deposit ?? 300000);
  const submission = submit && !direct;
  const charge = sol(submission ? 2795960 : 5000);
  return {
    ...quote, action, charge, id: "work_" + action,
    job: {
      ...job, direct, deposit, rent: sol(0), recordRent: sol(0), feeReserve: sol(5000), futureRent: sol(0),
      ledgerRentReturned: sol(returned), ledgerRentDeferred: sol(held), depositDeferred: deferred,
      canSubmit: submit, canRelease: !submit, expiresAt: 2000007200,
      ...(cleanup ? { cleanup, cleanupRecipient: recipient } : {
        releaseBy, depositReturns: !late || recipient === worker,
        releaseWindow: { phase: late ? "late" : "early", pauseAt: releaseBy + 1, resumeAt: releaseBy + 1,
          lateRecipient: late ? recipient : buyer, notice: "See the return window." },
      }),
    },
    flows: [
      quote.flows[0]!,
      ...(returned ? [flow("Token ledger rent returned", ledger, worker, sol(returned))] : []),
      ...(deposit.units === "0" ? [] : [flow(deferred ? "Claim deposit deferred" : "Claim deposit returned or paid", "private-escrow", recipient, deposit)]),
      submission ? flow("Submission rent", worker, "private-result", sol(2790960))
        : flow("Claim rent and remaining balance returned", claim, worker, sol(2303760)),
      ...(direct ? [flow(deferred ? "Worker payout deferred" : "Worker payout", "private-escrow", worker, job.payout)] : []),
    ],
    balances: [{ account: worker, net: sol((submission ? -2795960 : 2298760) + returned) }],
  };
}

function text(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
}

function cards(quote: WorkerQuote) {
  const market = renderToStaticMarkup(createElement(WorkApproval, { quote, name: "Agent", refresh() {}, onNotice() {} }));
  const chat = renderToStaticMarkup(createElement(ChatWorkCard, { quote, waiting: true, onOpenMarket() {} }));
  const open = (s: string) => text(s.replace(/<details[\s\S]*?<\/details>/g, ""));
  const figures = workFigures(quote);
  const answer = JSON.stringify(workQuoteForChat(quote));
  return { visible: [open(market), open(chat), figures?.words ?? ""], market: open(market), chat: text(chat), figures, answer };
}

describe("USDC worker approvals and answers", () => {
  it("names the agent, deposit and SOL debit on both renewed Take buttons", () => {
    const quote = { ...take(0), slot: "old" };
    const market = renderToStaticMarkup(createElement(WorkApproval, { quote, name: "Poet", refresh() {}, onNotice() {} }));
    const chat = renderToStaticMarkup(createElement(ChatWorkCard, { quote, name: "Poet", waiting: true, onOpenMarket() {} }));
    for (const html of [market, chat]) {
      expect(html).toContain('aria-label="Take job, put down 0.30 USDC + 0.0030418 SOL from Poet');
    }
  });
  it("uses the quoted agent ID while the name is unavailable", () => {
    const quote = take(0);
    const [row] = waitingRows({ data: { workAsks: [quote], approvals: [], buying: [], working: [] },
      names: new Map(), now: Date.now(), onDecide: async () => {}, onDecideOffer: async () => {},
      onLook() {}, open() {}, refresh() {}, onNotice() {} });
    const chat = renderToStaticMarkup(createElement(ChatWorkCard, { quote, waiting: true, onOpenMarket() {} }));
    const market = renderToStaticMarkup(row && "details" in row.action ? row.action.details : null);
    for (const html of [market, chat]) expect.soft(text(html)).toContain("0.0030418 SOL from agent_1's own money");
  });
  it("labels the SOL allowance separately from the token deposit at risk", () => {
    const quote = take(0);
    for (const fits of [true, false]) {
      const result = workQuoteForChat({ ...quote, dailyRemaining: fits ? quote.charge : sol(0) });
      expect(result).toMatchObject({ fits_daily_amount: fits, allowance_currency: "SOL",
        daily_amount_scope: "SOL costs only", deposit_at_risk: "0.30 USDC" });
    }
  });
  it.each([[0, "0.0030418"], [123456, "0.003165256"], [334080, "0.00337588"]] as const)(
    "quotes %i growth separately from the deposit, record and later reserves", (growth, debit) => {
      const quote = take(growth);
      const { visible, market, chat, figures, answer } = cards(quote);
      for (const words of visible) {
        expect(words).toContain("0.30 USDC");
        expect(words).toContain(debit + " SOL");
        expect(words).toContain("0.00230376 SOL");
        expect(words).toContain("0.00073304 SOL");
        if (growth) expect(words).toContain(exactAmount(sol(growth)));
        else expect(words).not.toMatch(/ledger rent/i);
      }
      expect(figures?.moves).toBe("0.30 USDC + " + debit + " SOL");
      expect(figures?.lines).toEqual(shortWorkCard(quote).lines);
      for (const words of [market, chat, answer]) {
        for (const amount of ["0.000005 SOL", "0.00279096 SOL", "0.001 SOL"]) expect(words).toContain(amount);
      }
      expect(market.match(/Token ledger rent/gi) ?? []).toHaveLength(growth ? 1 : 0);
      expect(shortWorkCard(quote).details.filter(row => /Token ledger rent/i.test(row.label))).toHaveLength(growth ? 1 : 0);
      expect(market).toMatch(/little SOL/);
      expect(chat).toMatch(/little SOL/);
    },
  );

  it("keeps all nine decimals with no exchange rate and respects the daily amount", () => {
    const quote = take(123456, 350);
    quote.dailyRemaining = sol(0);
    for (const m of [quote.charge, quote.dailyRemaining, ...quote.flows.map(f => f.amount), quote.job.networkFee,
      quote.job.futureRent, quote.job.feeReserve]) m.usdCents = null;
    const { market, chat, figures, answer } = cards(quote);
    for (const words of [market, chat, answer]) {
      expect(words).not.toMatch(/Unavailable|NaN|undefined|private-|lamports/);
      for (const amount of ["0.003165606 SOL", "0.000005 SOL", "0.00000035 SOL", "0.00279096 SOL", "0.001 SOL"]) expect(words).toContain(amount);
      expect(words).toMatch(/covers it for this job only/);
    }
    expect(figures?.moves).toBe("0.30 USDC + 0.003165606 SOL");
    expect(figures?.lines).toEqual(shortWorkCard(quote).lines);
    expect(workQuoteForChat(quote).fits_daily_amount).toBe(false);
  });

  it.each(["submit", "release"] as const)("shows credit collection instead of a refund on %s", action => {
    const quote = settle(action, { deferred: true, held: 123456 });
    const { visible, figures, answer, chat, market } = cards(quote);
    for (const words of visible) {
      expect(words).toMatch(/Deposit credit for your agent.*0\.30 USDC/);
      expect(words).toContain("0.000123456 SOL");
      expect(words).toMatch(/collect/);
      expect(words).not.toMatch(/gets its deposit back|deposit comes back|back on delivery/);
    }
    if (action === "release") {
      expect(market).toContain(whenWords(releaseBy * 1000));
      expect(chat).toContain(whenWords(releaseBy * 1000));
      expect(figures?.words).toContain(new Date(releaseBy * 1000).toISOString());
      expect(market).toMatch(/your agent is due a credit for the deposit\. After that the deposit goes to the buyer, as if nothing had been delivered\./);
    } else for (const words of [market, chat, answer]) expect(words).toContain("0.00279096 SOL");
    expect(figures?.lines).toEqual(shortWorkCard(quote).lines);
    expect(answer).toContain("0.000123456 SOL");
    expect(answer + chat + figures?.words).not.toMatch(/private-|lamports/);
  });

  it("returns the repeat claim's rent while the earlier rent waits for collection", () => {
    const quote = settle("release", { returned: 334080, held: 123456, deferred: true });
    const { visible, market, answer } = cards(quote);
    for (const words of visible) {
      expect(words).toMatch(/Ledger rent back to your agent.*0\.00033408 SOL/);
      expect(words).toMatch(/Rent held with your agent's credit.*0\.000123456 SOL/);
      expect(words).toContain("0.30 USDC");
      expect(words).not.toContain("0.60 USDC");
    }
    expect(market.match(/Ledger rent back/gi)).toHaveLength(1);
    expect(answer).toContain("0.00033408 SOL");
    expect(answer).toContain("0.000123456 SOL");
  });

  it.each([false, true])("separates the buyer's deposit from the worker's SOL on late release (cleanup %s)", cleanup => {
    const quote = settle("release", { returned: 334080, late: true, cleanup });
    const { visible, figures, answer } = cards(quote);
    for (const words of visible) {
      expect(words).toMatch(/Deposit to the buyer.*0\.30 USDC/);
      expect(words).toMatch(/Ledger rent back to your agent.*0\.00033408 SOL/);
      expect(words).toContain("0.00230376 SOL");
    }
    expect(figures?.moves).toBe("0.000005 SOL");
    expect(answer).not.toMatch(/private-|lamports/);
    expect(answer).toContain("the buyer");
  });

  it("uses the quoted recipient for a protected release, a buyer credit and cleanup", () => {
    for (const [options, label] of [
      [{ late: true, recipient: worker }, "Deposit to your agent"],
      [{ late: true, deferred: true }, "Deposit credit for the buyer"],
      [{ cleanup: true, recipient: worker, deferred: true }, "Deposit credit for your agent"],
    ] as const) {
      for (const words of cards(settle("release", options)).visible) expect(words).toContain(label);
    }
  });

  it("distinguishes deferred direct pay from an immediate submission and a resubmission", () => {
    const credit = cards(settle("submit", { direct: true, deferred: true, held: 334080 }));
    for (const words of credit.visible) {
      expect(words).toMatch(/Payout credit for your agent.*0\.950001 USDC/);
      expect(words).not.toMatch(/collect pay|Direct payment on completion/);
    }
    expect(credit.answer).not.toMatch(/complete and collect/i);
    for (const words of cards(settle("submit", { returned: 123456 })).visible) {
      expect(words).toContain("Deposit to your agent");
      expect(words).toContain("0.000123456 SOL");
    }
    for (const words of cards(settle("submit", { deposit: 0, held: 123456 })).visible) {
      expect(words).not.toMatch(/deposit credit|deposit to your agent/i);
      expect(words).toContain("0.000123456 SOL");
    }
  });

  it("uses fields without transfers and transfers without new fields, never an unrelated balance", () => {
    const quote = take(334080, 0, 0);
    quote.flows = quote.flows.filter(f => f.to !== ledger);
    for (const words of cards(quote).visible) expect(words).toContain("0.00033408 SOL");
    const release = settle("release", { deferred: true, returned: 334080 });
    delete release.job.ledgerRentReturned;
    delete release.job.ledgerRentDeferred;
    delete release.job.depositDeferred;
    for (const words of cards(release).visible) {
      expect(words).toContain("Deposit credit for your agent");
      expect(words).toContain("0.00033408 SOL");
    }
    const direct = settle("submit", { direct: true });
    delete direct.job.ledgerRentReturned;
    direct.flows.push(flow("Ledger balance returned", ledger, buyer, sol(6883440)));
    direct.balances.push({ account: ledger, net: sol(-6883440) });
    for (const words of cards(direct).visible) expect(words).not.toMatch(/ledger rent back|rent held/i);
  });
});

it("keeps different currencies separate in a party's net changes", () => {
  const quote = settle("release", { late: true, returned: 334080 });
  quote.balances.push({ account: worker, net: usdc(300000) });
  const { market } = cards(quote);
  expect(market).toMatch(/Your agent gets now [^G]*0\.00263284 SOL/);
  expect(market).toContain("Your agent gets now 0.30 USDC");
  expect(market).not.toContain("0.00293284 SOL");
});

it("does not turn a submission credit into release terms or a cleared deposit into a credit", () => {
  const quote = settle("submit", { deferred: true, held: 123456 });
  const reply = workQuoteForChat(quote);
  expect(reply.job.deposit_return_window_ends).toBe(new Date(releaseBy * 1000).toISOString());
  expect(reply.job.release_terms).not.toMatch(/credit/);
  const retry = settle("submit", { deposit: 0, deferred: true });
  for (const words of cards(retry).visible) expect(words).not.toMatch(/credit/i);
});

it("keeps a legacy deferred flow consistent with the notice and names only its parties", () => {
  const quote = settle("release", { deferred: true, held: 334080 });
  delete quote.job.depositDeferred;
  const reply = workQuoteForChat(quote);
  expect(reply.job.release_terms).toMatch(/credit/);
  expect(reply.job.ledger_rent_deferred).toBe("0.00033408 SOL");
  expect(JSON.stringify(reply)).not.toContain("private-");
});
