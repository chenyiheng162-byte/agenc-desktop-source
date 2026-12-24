import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import type { SavedForm } from "../src/renderer/src/components/market/marketDraftStore.js";

const scope = "sandbox:one";
const other = "sandbox:two";
const post: SavedForm = { at: Date.now(), revision: "start", fields: {
  request: "Keep these words", criteria: "First\nSecond", date: "", reviewUnit: "3600", reviewText: "22",
  days: "7", slots: "1", reputation: "0", mask: "1", usdc: false, reward: "2.50", fileNames: "report.txt",
} };
const hire: SavedForm = { at: post.at, revision: "other", fields: {
  request: "Once", criteria: "", date: "", reviewUnit: "86400", reviewText: "1", agentId: "buyer",
} };
let db: ReturnType<typeof installDraftDB>;
const disposals: (() => void)[] = [];
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const type = (node: MiniElement, value: string) => act(async () => {
  node.value = value;
  node.dispatchEvent(new MiniEvent("input"));
});
const journal = async (wallet = scope) =>
  (await import("../src/renderer/src/components/market/purchaseJournal.js")).purchaseJournal(wallet);
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(post.at);
  vi.stubGlobal("localStorage", { getItem: () => null });
  db = installDraftDB();
});
afterEach(async () => {
  await act(async () => disposals.splice(0).forEach(stop => stop()));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("restores both forms and the note on clock correction, expires only text at 30 days", async () => {
  const first = await journal();
  await first.save("post", undefined, post);
  await first.save("hire:item", undefined, hire);
  db.books.get(scope)!.changes = { delivery: { jobId: "j", text: "One change", at: post.at } };
  db.books.get(scope)!.pending = { slot: "hire:item", id: "uncertain" };
  vi.resetModules();
  vi.setSystemTime(post.at - 1);
  expect((await (await journal(other)).read()).drafts).toEqual({});
  expect((await (await journal("mainnet:one")).read()).drafts).toEqual({});
  const back = await (await journal()).read();
  expect.soft(back.drafts).toEqual({ post, "hire:item": hire });
  expect.soft(back.changes?.delivery?.text).toBe("One change");
  vi.resetModules();
  vi.setSystemTime(post.at + 30 * 86_400_000);
  const old = await (await journal()).read();
  expect(old.drafts).toEqual({});
  expect(old.changes).toEqual({});
  expect(old.pending?.id).toBe("uncertain");
});

it.each(["onblocked", "onerror"])("reports a failed open (%s) and can retry in the same window", async event => {
  const storage = globalThis.indexedDB;
  vi.stubGlobal("indexedDB", { open() {
    const request: Record<string, unknown> = { error: new Error("Cannot open") };
    queueMicrotask(() => (request[event] as (() => void) | undefined)?.());
    return request;
  } });
  const first = await journal();
  const result = first.read().then(() => "opened", () => "failed");
  await tick(1);
  expect.soft(await Promise.race([result, "stuck"])).toBe("failed");
  vi.stubGlobal("indexedDB", storage);
  const retry = first.read().then(() => "opened", () => "failed");
  await tick(1);
  expect(await Promise.race([retry, "stuck"])).toBe("opened");
});

it("treats a damaged pending purchase as unknown and blocks another decision", async () => {
  const { window } = installMiniDom();
  const call = vi.fn(async () => ({ ok: true, result: { job: { id: "second" } } }));
  window.agenc = { marketCall: call };
  db.books.set(scope, { drafts: { post }, pending: false as never });
  const first = await journal();
  await expect(first.confirm("second", "post", post.revision)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  expect(db.books.get(scope)?.drafts.post).toEqual(post);
});

async function windows() {
  const dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const node = create(tag);
    if (tag === "textarea") Object.defineProperty(node, "defaultValue", { set(value) { node.value = value; } });
    return node;
  };
  const mock = (await import("../src/renderer/src/devMockMarket.js")).createMockMarket();
  const call = vi.fn(mock.marketCall);
  dom.window.agenc = { ...mock, timeline: false, marketCall: call };
  const { marketCall } = await import("../src/renderer/src/market.js");
  const { services } = await marketCall("market.find", { limit: 1 });
  const agents = (await marketCall("overview", {})).agents;
  const { MarketHire } = await import("../src/renderer/src/components/market/MarketHire.js");
  const { createRoot } = await import("react-dom/client");
  const hired = vi.fn();
  async function open() {
    const box = dom.document.body.appendChild(dom.document.createElement("div"));
    const root = createRoot(box as unknown as Element);
    disposals.push(() => root.unmount());
    const render = (shown = true) => act(async () => root.render(createElement(MarketHire, {
      walletScope: scope, shown, agents, chatAgentId: agents[0]!.id, postCost: null, onHired: hired, refresh() {},
      search: { services, hold() {}, filters: {}, query: "", readAt: null, fee: null, error: null, total: 1, nextOffset: 1 } as never,
    })));
    await render();
    const button = (text: string) => box.querySelectorAll("button").find(b => b.textContent === text);
    const field = () => box.querySelector("textarea")!;
    const submit = () => box.querySelector(".market-hire-form")!.querySelector(".market-button-primary")!;
    return { box, button, field, submit, render, leave: () => act(async () => root.render(null)) };
  }
  return { dom, open, call, hired, decisions: () => call.mock.calls.filter(([m]) => m === "approvals.decide") };
}

it("keeps typing on a full disk and does not report Cancel until the clear commits", async () => {
  await (await journal()).save("post", undefined, post);
  const f = await windows();
  const tab = await f.open();
  db.failCommit = true;
  await type(tab.field(), "Unsaved");
  expect(tab.box.textContent).toMatch(/could not save/);
  await tick(500);
  expect(f.decisions()).toEqual([]);
  db.failCommit = false;
  await type(tab.field(), "Unsaved plus one");
  expect.soft(tab.field()?.value).toBe("Unsaved plus one");
  expect.soft(db.books.get(scope)?.drafts.post?.fields.request).toBe("Unsaved plus one");
  db.failCommit = true;
  await click(tab.button("Cancel")!);
  expect(tab.field()?.value).toBe("Unsaved plus one");
  db.failCommit = false;
  await click(tab.button("Cancel")!);
  await tab.leave();
  expect((await f.open()).field()).toBeNull();
});

it("does not erase local typing on a concurrent edit or overwrite the other window", async () => {
  await (await journal()).save("post", undefined, post);
  const f = await windows();
  const a = await f.open(), b = await f.open();
  await type(a.field(), "First edit");
  await type(b.field(), "My unsaved paragraph");
  expect(b.field().value).toBe("My unsaved paragraph");
  expect(b.box.textContent).toMatch(/another window/);
  expect(db.books.get(scope)?.drafts.post?.fields.request).toBe("First edit");
  await tick(500);
  expect(b.submit().hasAttribute("disabled")).toBe(true);
  expect(f.decisions()).toHaveLength(0);
});

it.each(["post", "hire"])("renews a %s after a forward clock step without waiting for focus or a press", async kind => {
  if (kind === "post") await (await journal()).save("post", undefined, post);
  const f = await windows();
  const tab = await f.open();
  if (kind === "hire") {
    await click(tab.button("Hire")!);
    await type(tab.field(), "Saved hire");
    await tab.render(false);
    await tab.render();
    await tab.leave();
    await tab.render();
    await click(tab.button("Hire")!);
    expect(tab.field().value).toBe("Saved hire");
  }
  await tick(300);
  const old = tab.submit();
  const label = kind === "post" ? "Post for $3.17 in all" : "Hire for $1.02 in all";
  expect.soft(old.textContent).toBe(label + " from your main balance");
  const sol = kind === "post" ? "0.0317 SOL" : "0.0102 SOL";
  expect.soft(old.getAttribute("aria-label")).toBe(old.textContent + " (" + sol + ")");
  expect.soft(old.getAttribute("title")).toBe(old.getAttribute("aria-label"));
  expect.soft(old.hasAttribute("data-market-exact-amount")).toBe(false);
  const quotes = () => f.call.mock.calls.filter(([method]) => method.startsWith("wallet.quote"));
  expect(quotes()).toHaveLength(1);
  vi.setSystemTime(Date.now() + 31 * 60_000);
  await tick(2000);
  expect(quotes()).toHaveLength(2);
  expect(old === tab.submit()).toBe(false);
  await click(old);
  expect(f.decisions()).toHaveLength(0);
  await click(tab.submit());
  expect(f.decisions()).toHaveLength(1);
  await tab.leave();
  expect(Object.keys(db.books.get(scope)!.drafts)).toHaveLength(0);
});

it("does not replay a pending write from another window or after a lost answer and restart", async () => {
  await (await journal()).save("post", undefined, post);
  const f = await windows();
  const a = await f.open();
  await tick(300);
  const sent = Promise.withResolvers<void>();
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => {
    if (method !== "approvals.decide") return original(method, params);
    await sent.promise;
    return { ok: false, error: { code: "NETWORK", message: "No answer" } };
  });
  await click(a.submit());
  expect(f.decisions()).toHaveLength(1);
  const b = await f.open();
  const approve = b.button("Approve this quote");
  if (approve) await click(approve);
  await act(async () => sent.resolve());
  await a.leave();
  await b.leave();
  vi.resetModules();
  const book = await (await journal()).read();
  expect(book.pending?.id).toBeTruthy();
  await b.render();
  const again = b.button("Approve this quote");
  if (again) await click(again);
  expect(f.decisions()).toHaveLength(1);
  expect(b.button("Check again")).toBeTruthy();
});

it.each(["changed post payer", "different request", "missing hire payer", "missing job ID"])("withholds the purchase for a %s", async fault => {
  const hiring = fault === "missing hire payer";
  if (!hiring) await (await journal()).save("post", undefined, post);
  const f = await windows();
  const original = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => {
    const answer = await original(method, params);
    if (answer.ok && (method.startsWith("wallet.quote") || method === "approvals.outcome")) {
      const { approval } = answer.result as { approval: { agentId?: string; request: string; jobId?: string } };
      if (hiring) delete approval.agentId;
      else if (fault === "missing job ID") delete approval.jobId;
      else if (fault === "different request") approval.request = "Different instructions";
      else approval.agentId = "other";
    }
    return answer;
  });
  const a = await f.open();
  if (hiring) {
    await click(a.button("Hire")!);
    await type(a.field(), "A short brief");
  }
  await tick(300);
  await click(a.submit());
  expect(f.decisions()).toHaveLength(0);
  expect(a.box.textContent).toMatch(fault === "missing job ID" ? /incomplete|new quote/i : /buyer|payer|request changed/i);
});

it.each([
  ["request", " ", /describe the request/i],
  ["reward", "0", /positive reward/i],
  ["mask", "0", /check the ability code/i],
  ["reputation", "12000", /check the minimum reputation/i],
] as const)("explains a saved %s that blocks both posting buttons", async (key, value, reason) => {
  await (await journal()).save("post", undefined, { ...post, fields: { ...post.fields, [key]: value } });
  const f = await windows();
  const a = await f.open();
  await tick(300);
  expect(a.submit().hasAttribute("disabled")).toBe(true);
  expect(a.button("Add to list")!.hasAttribute("disabled")).toBe(true);
  expect(a.box.textContent).toMatch(reason);
  expect(f.decisions()).toHaveLength(0);
});

it("explains why Hire is disabled on an empty brief", async () => {
  const f = await windows();
  const a = await f.open();
  await click(a.button("Hire")!);
  expect(a.submit().hasAttribute("disabled")).toBe(true);
  expect(a.box.textContent).toContain("Describe the work to get a quote.");
});

it("keeps all typed fields after a long invalid amount is corrected", async () => {
  await (await journal()).save("post", undefined, post);
  const f = await windows();
  const a = await f.open();
  const reward = a.box.querySelector(".market-dollar")!.querySelector("input")!;
  Object.assign(reward, { type: "text" });
  await type(reward, "9".repeat(65));
  await type(reward, "3.50");
  await a.leave();
  expect((await (await journal()).read()).drafts.post?.fields.reward).toBe("3.50");
});

it("a quota error cannot hide the previous pending ID on a read", async () => {
  const j = await journal();
  await j.save("post", undefined, post);
  db.books.get(scope)!.pending = { slot: "post", id: "uncertain" };
  const existing = globalThis.indexedDB;
  vi.resetModules();
  vi.stubGlobal("indexedDB", { open() {
    const request = existing.open("agenc.market.forms", 1);
    const wrap = { result: null as unknown as IDBDatabase, onsuccess() {} };
    request.onsuccess = () => {
      const transaction = request.result.transaction.bind(request.result);
      wrap.result = Object.assign(request.result, {
        transaction(...args: Parameters<IDBDatabase["transaction"]>) {
          const tx = transaction(...args);
          const open = tx.objectStore.bind(tx);
          tx.objectStore = name => Object.assign(open(name), { put() { throw new Error("Quota exceeded"); } });
          return tx;
        },
      });
      wrap.onsuccess();
    };
    return wrap;
  } });
  const second = await journal();
  expect((await second.read()).pending?.id).toBe("uncertain");
  await expect(second.clear("uncertain")).rejects.toThrow();
  expect(db.books.get(scope)?.pending?.id).toBe("uncertain");
});

it("reopens a blocked store from the panel without replacing the saved post", async () => {
  db.books.set(scope, { drafts: { post }, pending: null });
  const storage = globalThis.indexedDB;
  const f = await windows();
  vi.stubGlobal("indexedDB", { open() {
    const request = { onblocked() {} };
    queueMicrotask(() => request.onblocked());
    return request;
  } });
  const tab = await f.open();
  expect(tab.box.textContent).toMatch(/could not (read|open)/i);
  expect(tab.field()).toBeNull();
  vi.stubGlobal("indexedDB", storage);
  await click(tab.button("Try again")!);
  expect(tab.field().value).toBe(post.fields.request);
  expect(f.decisions()).toHaveLength(0);
});

it.each(["missing", "different"])("keeps a %s outcome fenced across restarts until the right receipt returns", async mode => {
  await (await journal()).save("post", undefined, post);
  vi.resetModules();
  const first = await windows();
  const a = await first.open();
  await tick(300);
  const original = first.call.getMockImplementation()!;
  first.call.mockImplementation(async (method, params) => {
    if (method === "approvals.decide") return { ok: false, error: { code: "NETWORK", message: "No reply." } };
    return original(method, params);
  });
  await click(a.submit());
  expect(first.decisions()).toHaveLength(1);
  const id = db.books.get(scope)!.pending!.id;
  await a.leave();
  vi.resetModules();
  const next = await windows();
  const send = next.call.getMockImplementation()!;
  let confirmed = false;
  next.call.mockImplementation(async (method, params) => {
    if (method !== "approvals.outcome") return send(method, params);
    if (!confirmed && mode === "missing") return { ok: false, error: { code: "NOT_FOUND", message: "Receipt unavailable." } };
    return { ok: true, result: { status: "approved", approval: { id: confirmed ? id : "other" }, job: { id: "original" } } } as never;
  });
  const b = await next.open();
  expect(b.button("View job")).toBeUndefined();
  expect(b.button("Return to services")).toBeUndefined();
  expect(db.books.get(scope)!.pending?.id).toBe(id);
  confirmed = true;
  await click(b.button("Check again")!);
  await click(b.button("View job")!);
  expect(next.decisions()).toHaveLength(0);
  await b.leave();
  vi.resetModules();
  expect(await (await journal()).read()).toMatchObject({ drafts: {}, pending: null });
});

it.each(["reused ID", "different reward"])("blocks a replacement post with a %s after an edit", async fault => {
  await (await journal()).save("post", undefined, post);
  const f = await windows();
  const original = f.call.getMockImplementation()!;
  let first = "";
  f.call.mockImplementation(async (method, params) => {
    const reply = await original(method, params);
    if (method === "wallet.quotePost" && reply.ok) {
      const { approval } = reply.result as { approval: { id: string; price: { usdCents: number; lamports: string } } };
      if (!first) first = approval.id;
      else if (fault === "reused ID") approval.id = first;
      else approval.price = { usdCents: 500, lamports: "50000000" };
    }
    return reply;
  });
  const tab = await f.open();
  await tick(300);
  const old = tab.submit();
  await type(tab.field(), "Changed request");
  await tick(300);
  await click(old);
  await click(tab.submit());
  expect(f.decisions()).toHaveLength(0);
  expect(db.books.get(scope)?.drafts.post?.fields.request).toBe("Changed request");
});

it("waits after a restart between reservation and dispatch, then restores an expired unspent form", async () => {
  const j = await journal();
  await j.save("post", undefined, post);
  vi.resetModules();
  const next = await journal();
  await expect(next.confirm("held", "post", post.revision, () => { throw Error("Stopped before dispatch"); }))
    .rejects.toThrow("Stopped before dispatch");
  vi.resetModules();
  const f = await windows();
  const initial = f.call.getMockImplementation()!;
  const quote = await initial("wallet.quotePost", { request: post.fields.request, reward: { usdCents: 250 } });
  if (!quote.ok) throw Error("No fixture quote");
  const { approval, job } = quote.result as { approval: { id: string }; job: object };
  let expired = false;
  f.call.mockImplementation(async (method, params) => method === "approvals.outcome"
    ? { ok: true, result: { status: expired ? "expired" : "pending", job, approval: { ...approval, id: "held" } } } as never
    : initial(method, params));
  const b = await f.open();
  expect(!!b.button("Approve this quote")).toBe(false);
  expect(db.books.get(scope)?.pending).toMatchObject({ slot: "post", id: "held" });
  expired = true;
  await click(b.button("Check again")!);
  await click(b.button("Return to services")!);
  expect(b.field().value).toBe(post.fields.request);
  await b.leave();
  vi.resetModules();
  expect(await (await journal()).read()).toMatchObject({ pending: null, drafts: { post } });
  expect(f.decisions()).toHaveLength(0);
});

it.each(["Post", "Hire"])("only explains automatic file checks for named outputs in %s", async kind => {
  const postForm = kind === "Post";
  if (postForm) await (await journal()).save("post", undefined, post);
  const f = await windows();
  const tab = await f.open();
  if (postForm) {
    expect(tab.box.textContent).toContain("first confirmed miss");
    await type(tab.box.querySelector('[aria-label="Required files"]')!, "");
  } else {
    await click(tab.button("Hire")!);
    await type(tab.field(), "A plain text answer");
  }
  await tick(300);
  expect(tab.box.textContent).toContain("ask for changes twice");
  expect(tab.box.textContent).not.toContain("first confirmed miss");
  expect(tab.box.textContent).not.toContain("automatic turn-down");
});

it("keeps a single Hire decision across the listing check, a second window, a lost reply and two restarts", async () => {
  const f = await windows();
  const a = await f.open();
  await click(a.button("Hire")!);
  await type(a.field(), "Edit this once");
  await tick(300);
  const original = f.call.getMockImplementation()!;
  const gate = Promise.withResolvers<void>();
  f.call.mockImplementation(async (method, params) => {
    if (method !== "approvals.decide") return original(method, params);
    await gate.promise;
    return { ok: false, error: { code: "NETWORK", message: "No reply." } };
  });
  await click(a.submit());
  expect(f.decisions()).toHaveLength(1);
  const id = db.books.get(scope)!.pending!.id;
  const b = await f.open();
  const replay = b.button("Approve this quote");
  if (replay) await click(replay);
  await act(async () => gate.resolve());
  expect.soft(f.decisions()).toHaveLength(1);
  expect(a.box.textContent).toContain("Hire Haiku Writer");
  await a.leave();
  await b.leave();
  vi.resetModules();
  const restarted = await windows();
  const read = restarted.call.getMockImplementation()!;
  restarted.call.mockImplementation(async (method, params) => {
    if (method !== "approvals.outcome") return read(method, params);
    expect(params).toEqual({ approvalId: id });
    return { ok: true, result: { status: "approved", approval: { id }, job: { id: "hire" } } } as never;
  });
  const back = await restarted.open();
  await click(back.button("View job")!);
  await back.leave();
  vi.resetModules();
  expect(await (await journal()).read()).toMatchObject({ drafts: {}, pending: null });
  expect(restarted.decisions()).toHaveLength(0);
});

it("can keep a missing outcome read-only and open a different form without losing either", async () => {
  db.books.set(scope, { drafts: { post }, pending: { slot: "post", id: "unsure" } });
  const f = await windows();
  const a = await f.open();
  expect(a.button("Check later")).toBeTruthy();
  await click(a.button("Check later")!);
  await a.leave();
  const b = await f.open();
  expect(b.box.textContent).toContain("Keep these words");
  expect(b.box.textContent).toContain("First\nSecond");
  expect(b.box.textContent).toContain("report.txt");
  expect(b.field()).toBeNull();
  await click(b.button("Post a request")!);
  await type(b.field(), "A different request");
  const read = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => method === "approvals.outcome"
    ? { ok: true, result: { status: "approved", approval: { id: "unsure" }, job: { id: "paid" } } } as never
    : read(method, params));
  await click(b.button("Check result")!);
  await click(b.button("View job")!);
  expect(db.books.get(scope)?.drafts.post?.fields.request).toBe("A different request");
  expect(JSON.stringify(db.books.get(scope))).not.toContain("unsure");
  expect(f.decisions()).toHaveLength(0);
});

it("keeps the form reserved when a successful reply is for a different job", async () => {
  await (await journal()).save("post", undefined, post);
  const f = await windows();
  const a = await f.open();
  await tick(300);
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => method === "approvals.decide"
    ? { ok: true, result: { job: { id: "another", status: "waiting" } } } as never
    : send(method, params));
  await click(a.submit());
  expect(db.books.get(scope)?.pending?.slot).toBe("post");
  expect(db.books.get(scope)?.drafts.post?.fields.request).toBe(post.fields.request);
  expect(f.decisions()).toHaveLength(1);
});

it("shows only the two check buttons after a lost answer while the quote is still pending", async () => {
  await (await journal()).save("post", undefined, post);
  const f = await windows();
  const a = await f.open();
  await tick(300);
  const read = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => method === "approvals.decide"
    ? { ok: false, error: { code: "UNKNOWN", message: "Reply lost." } } as never : read(method, params));
  await click(a.submit());
  const card = a.box.querySelector(".market-purchase-check")!;
  expect(card.textContent).toContain("It is not known yet whether this went through.");
  expect(card.querySelectorAll(".market-button").map(b => b.textContent)).toEqual(["Check again", "Check later"]);
  await click(a.button("Check again")!);
  expect(f.decisions()).toHaveLength(1);
});

it("keeps a refused preview hire filled in, with its reason and no pending approval", async () => {
  const f = await windows();
  await f.call("wallet.withdraw", { amount: "all" });
  const a = await f.open();
  await click(a.button("Hire")!);
  await type(a.field(), "Three logo ideas for a bakery.");
  await tick(300);
  await click(a.submit());
  expect.soft(a.field()?.value).toBe("Three logo ideas for a bakery.");
  expect.soft(a.box.querySelector(".market-hire-form")?.textContent).toContain("There is not enough in your balance");
  expect.soft(db.books.get(scope)?.pending).toBeNull();
  expect(await f.call("approvals.list", {})).toMatchObject({ ok: true, result: { approvals: [] } });
});

it("does not offer a new post when the previous wallet kept a Waiting for you approval", async () => {
  await (await journal()).save("post", undefined, post);
  const f = await windows();
  const a = await f.open();
  await tick(300);
  const send = f.call.getMockImplementation()!;
  f.call.mockImplementation(async (method, params) => {
    if (method === "approvals.decide") return { ok: false, error: { code: "NOT_ENOUGH_MONEY", message: "Add money." } };
    if (method === "jobs.get") return { ok: true, result: { job: { status: "needs_approval" } } } as never;
    return send(method, params);
  });
  await click(a.submit());
  const card = a.box.querySelector(".market-purchase-check")!;
  expect.soft(card.textContent).toContain("Add money. Your request is under Notifications.");
  expect.soft(card.textContent).not.toMatch(/unconfirmed/i);
  for (const button of card.querySelectorAll("button")) expect.soft(button.getAttribute("class")).toContain("market-button");
  expect(a.field()).toBeNull();
  expect(db.books.get(scope)?.pending?.slot).toBe("post");
  await click(a.button("Check later")!);
  await click(a.button("Check result")!);
  expect(a.box.querySelector(".market-purchase-check")?.textContent).toContain("Add money. Your request is under Notifications.");
  expect(f.decisions()).toHaveLength(1);
});

it("retires the pre-drafts ID when a deferred purchase is resolved", async () => {
  let saved: string | null = "earlier";
  vi.stubGlobal("localStorage", { getItem: () => saved, removeItem: () => { saved = null; } });
  const j = await journal();
  expect((await j.read()).pending?.id).toBe("earlier");
  await j.keep("earlier");
  await j.finishCheck("earlier");
  expect((await j.read()).pending).toBeNull();
});

it.each(["approve", "decline", "expires", "approved elsewhere", "two windows", "changed amount"])(
  "recovers a network refusal before saving with the same quote (%s)", async mode => {
    await (await journal()).save("post", undefined, post);
    const f = await windows();
    const a = await f.open();
    await tick(300);
    const send = f.call.getMockImplementation()!;
    const sent = Promise.withResolvers<void>();
    let first = true;
    const retry = Promise.withResolvers<void>();
    f.call.mockImplementation(async (method, params) => {
      if (method === "approvals.decide" && first) {
        first = false;
        await sent.promise;
        return { ok: false, error: { code: "NETWORK", message: "502" } };
      }
      if (method === "approvals.decide" && mode === "two windows") await retry.promise;
      return send(method, params);
    });
    const approve = (box: MiniElement) => box.querySelectorAll("button").find(b => b.textContent === "Approve $3.17 from your main balance");
    await click(a.submit());
    const b = await f.open();
    expect(approve(b.box)).toBeUndefined();
    expect(b.button("Decline")).toBeUndefined();
    expect(b.box.textContent).not.toContain("Nothing was paid");
    await act(async () => sent.resolve());
    const id = db.books.get(scope)!.pending!.id;
    const params = { approvalId: id, approve: true };
    expect(a.box.textContent).toContain("The connection failed. Nothing was paid.");
    const yes = approve(a.box)!;
    expect(yes).toBeTruthy();
    expect(yes.getAttribute("class")).toContain("market-button-primary");
    expect(yes.getAttribute("aria-label")).toBe(yes.textContent + " (0.0317 SOL)");
    expect(a.button("Decline")).toBeTruthy();
    if (mode === "expires") {
      vi.setSystemTime(Date.now() + 31 * 60_000);
      await click(yes);
      expect(f.decisions()).toHaveLength(1);
      expect(a.box.textContent).toMatch(/expired/i);
      return;
    }
    if (mode === "approved elsewhere") {
      await send("approvals.decide", params);
      await click(yes);
      expect(f.decisions()).toHaveLength(1);
      expect(a.button("View job")).toBeTruthy();
      expect(approve(a.box)).toBeUndefined();
      return;
    }
    if (mode === "changed amount") {
      f.call.mockImplementation(async (method, args) => {
        const answer = await send(method, args);
        if (method === "approvals.outcome" && answer.ok) {
          const approval = (answer.result as { approval: { total: object } }).approval;
          approval.total = { lamports: "9000000000", usdCents: 90000 };
        }
        return answer;
      });
      await click(yes);
      expect(f.decisions()).toHaveLength(1);
      expect(a.box.textContent).toMatch(/changed/i);
      return;
    }
    const c = await f.open();
    if (mode === "decline") {
      await click(a.button("Decline")!);
      expect(a.field().value).toBe(post.fields.request);
    } else {
      await click(yes);
      if (mode === "two windows") {
        await click(c.button("Decline")!);
        expect(f.decisions()).toHaveLength(2);
        await act(async () => retry.resolve());
      }
    }
    expect(f.decisions()).toEqual([["approvals.decide", params], ["approvals.decide", { ...params, approve: mode !== "decline" }]]);
    expect(db.books.get(scope)?.pending).toBeNull();
  });

it("does not restore a new form when the previous wallet refreshed the held approval", async () => {
  db.books.set(scope, { drafts: { post }, pending: { id: "original", slot: "post" } });
  const f = await windows();
  const base = f.call.getMockImplementation()!;
  const job = { id: "request", status: "needs_approval" };
  f.call.mockImplementation(async (method, params) => {
    if (method === "approvals.outcome") return { ok: true, result: { status: "expired", job,
      approval: { id: "original", jobId: job.id } } } as never;
    if (method === "jobs.get") return { ok: true, result: { job } } as never;
    return base(method, params);
  });
  const a = await f.open();
  expect(a.button("Return to services")).toBeUndefined();
  expect(a.box.textContent).toContain("This job still needs approval. Check Notifications.");
  expect(db.books.get(scope)?.pending?.id).toBe("original");
  Object.assign(job, { status: "waiting", role: "buying", publicationVerified: true });
  await click(a.button("Check again")!);
  expect(a.button("View job")).toBeTruthy();
  await click(a.button("View job")!);
  expect(db.books.get(scope)?.pending).toBeNull();
  expect(db.books.get(scope)?.drafts.post).toBeUndefined();
  expect(f.decisions()).toHaveLength(0);
});

// "Unconfirmed purchase" stood above the services for three days, for a request that had been posted, delivered and turned
// down, because nobody had pressed "Check result" (0.1.39).
describe("a purchase set aside", () => {
  type Outcome = { status: string; approval?: object; job?: object };
  const asked = "unsure";
  const answer = (status: string, job: object, approval: object = {}): Outcome => ({ status, approval: { id: asked, ...approval }, job: { id: "job", kind: "request", title: "Ten names for a garden cafe", ...job } });
  /** Hire with one purchase set aside. `say` is what the wallet answers about it, null for no answer. */
  async function hire(say: () => Outcome | null | Promise<Outcome | null>, at?: number) {
    db.books.set(scope, { drafts: {}, pending: null, checks: [{ id: asked, slot: "post", draft: post, ...(at !== undefined && { at }) }] });
    const f = await windows(), times: number[] = [], read = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (method, params) => {
      if (method !== "approvals.outcome") return read(method, params);
      expect(params).toEqual({ approvalId: asked });
      times.push(Date.now() - post.at);
      const result = await say();
      return (result ? { ok: true, result } : { ok: false, error: { code: "NETWORK", message: "No reply." } }) as never;
    });
    const tab = await f.open();
    const card = () => tab.box.querySelector(".market-purchase-check");
    const kept = () => db.books.get(scope)?.checks?.length ?? 0;
    return { ...f, tab, card, kept, times };
  }
  /** Nothing here may ever post, pay or bring the words back into a form. */
  const nothingSent = (f: Awaited<ReturnType<typeof hire>>) => {
    expect(f.decisions()).toEqual([]);
    expect(f.call.mock.calls.filter(([method]) => method.startsWith("wallet."))).toEqual([]);
    expect(db.books.get(scope)).toMatchObject({ drafts: {}, pending: null });
  };

  it.each([
    ["the yes arrived", answer("approved", { status: "in_review" })],
    ["it went ahead on a new quote", answer("expired", { status: "waiting", role: "buying", publicationVerified: true }, { jobId: "job" })],
  ])("goes by itself when Hire opens and %s", async (_what, outcome) => {
    const f = await hire(() => outcome);
    expect(f.card()).toBeNull(); // It does not flash up before the answer.
    await tick(1);
    expect(f.card()).toBeNull();
    expect(f.kept()).toBe(0);
    expect(f.hired).not.toHaveBeenCalled(); // The person stays where they are. The job is in Jobs.
    expect(f.times).toEqual([0]);
    nothingSent(f);
  });

  it.each([["expired", "The quote ran out"], ["declined", "It was declined"]])("says in a line that nothing was paid when its quote %s, until the person closes it", async (status, why) => {
    const f = await hire(() => answer(status, { status: "declined" }));
    await tick(1);
    expect(f.card()).toBeNull();
    const line = f.tab.box.querySelectorAll("p").find(node => node.textContent.startsWith("Not posted"))!;
    expect(line.textContent).toBe(`Not posted: Ten names for a garden cafe. ${why} and nothing was paid. Close`);
    await tick(600_000);
    expect(f.times).toHaveLength(1);
    expect(f.kept()).toBe(1);
    await click(line.querySelector("button")!);
    expect(f.kept()).toBe(0);
    expect(f.tab.box.textContent).not.toContain("Ten names");
    nothingSent(f);
  });

  it.each([
    ["no answer comes", () => null],
    ["the quote still waits for a yes", () => answer("pending", { status: "needs_approval" })],
    ["the answer is about another purchase", () => answer("approved", {}, { id: "another" })],
  ])("stays as it is while %s, asks at the pace of the panel's reads, and goes once it is known", async (_what, unknown) => {
    let known = false;
    const f = await hire(() => known ? answer("approved", { status: "delivered" }) : unknown());
    await tick(1);
    expect(f.card()!.textContent).toContain("Unconfirmed purchase");
    expect(f.card()!.textContent).toContain(post.fields.request);
    expect(f.card()!.querySelectorAll("button").map(b => b.textContent)).toEqual(["Check result"]);
    await tick(600_000);
    // 10 s apart at first, then twice as long each time, up to two minutes.
    expect(f.times.map(at => Math.round(at / 1000))).toEqual([0, 10, 20, 40, 80, 160, 280, 400, 520]);
    expect(f.card()!.textContent).toContain("Unconfirmed purchase");
    await f.tab.render(false);
    await tick(600_000);
    expect(f.times).toHaveLength(9);
    known = true;
    await f.tab.render();
    await tick(1);
    expect(f.card()).toBeNull();
    expect(f.kept()).toBe(0);
    nothingSent(f);
  });

  it("is not asked about in its first three minutes, and shows at once then", async () => {
    const f = await hire(() => answer("approved", {}), post.at);
    expect(f.card()!.textContent).toContain("Unconfirmed purchase");
    await tick(179_000);
    expect(f.times).toEqual([]);
    await tick(1_001);
    expect(f.times).toHaveLength(1);
    expect(f.card()).toBeNull();
  });

  it("shows after a second when the answer takes its time, and goes when it comes", async () => {
    const late = Promise.withResolvers<Outcome>();
    const f = await hire(() => late.promise);
    await tick(900);
    expect(f.card()).toBeNull();
    await tick(200);
    expect(f.card()!.textContent).toContain("Unconfirmed purchase");
    await act(async () => late.resolve(answer("approved", {})));
    expect(f.card()).toBeNull();
    expect(f.kept()).toBe(0);
  });

  it("leaves the answer to a press on screen until the person goes on", async () => {
    let known = false;
    const f = await hire(() => known ? answer("approved", {}) : null);
    await tick(1);
    known = true;
    await click(f.tab.button("Check result")!);
    expect(f.card()!.textContent).toContain("Market already received your approval.");
    await tick(600_000);
    expect(f.times).toHaveLength(2);
    await click(f.tab.button("View job")!);
    expect(f.hired).toHaveBeenCalledOnce();
    expect(f.kept()).toBe(0);
    nothingSent(f);
  });
});
