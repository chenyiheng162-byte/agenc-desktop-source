/** Where Market opens when the person clicks one of its system notifications, and what a press means right after it. */
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { selectMarketJob } from "../../market.js";
import { MarketPane } from "./MarketPane.js";
import { keepMarketPlace, resetOpenJobsMemoryForTest } from "./openJobsMemory.js";

vi.mock("../../market.js", async load => ({ ...await load<typeof import("../../market.js")>(), useMarketPanel: () => ({
  host: { network: "mainnet", status: "ready" },
  data: { overview: { network: "mainnet", main: { address: "fixture" }, agents: [] }, buying: [], working: [], approvals: [], offerAsks: [], workAsks: [] },
  loadError: null,
}) }));
vi.mock("./MarketHome.js", () => ({ MarketHome: () => null }));
vi.mock("./MarketHire.js", () => ({ MarketHire: () => null, useServices: () => ({}) }));
const pay = vi.hoisted(() => vi.fn());
vi.mock("./MarketJobs.js", async () => {
  const { createElement } = await import("react");
  return { MarketJobs: () => createElement("button", { onClick: pay }, "Approve and pay"), isOpenJob: () => false };
});
vi.mock("./WaitingForYou.js", () => ({ useWaitingRows: () => ({ rows: [], count: 1 }), WaitingList: () => null }));

afterEach(() => { resetOpenJobsMemoryForTest(); vi.unstubAllGlobals(); vi.restoreAllMocks(); pay.mockClear(); });

it.each([true, false])("shows what waits for a yes when its notice is clicked, with Market already open: %s", async open => {
  const dom = installMiniDom();
  vi.stubGlobal("Event", MiniEvent);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const show = () => act(async () => root.render(createElement(MarketPane)));
  const tab = () => dom.document.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
  // Market stands where it was used last.
  keepMarketPlace({ place: "hire", role: "buying" });
  if (open) {
    await show();
    expect(tab()).toBe("Hire");
  }
  await act(async () => selectMarketJob("notifications"));
  if (!open) await show();
  expect(tab()).toBe("Notifications1");
  await act(async () => selectMarketJob({ jobId: "job_1", role: "working" }));
  expect(tab()).toBe("Jobs");
  await act(async () => root.unmount());
});

// After a hire Jobs shows the new job by itself, and the pointer rests where "Hire" was.
it("takes no press for another job while Jobs goes to the one that came", async () => {
  const dom = installMiniDom();
  vi.stubGlobal("Event", MiniEvent);
  const { createRoot } = await import("react-dom/client");
  const panel = dom.document.body.appendChild(dom.document.createElement("div"));
  panel.setAttribute("class", "market-workspace-panel");
  const root = createRoot(panel as unknown as Element);
  const clock = vi.spyOn(performance, "now").mockReturnValue(10_000);
  const press = async (name: string, at: number) => {
    clock.mockReturnValue(at);
    await act(async () => { buttonNamed(dom, name)!.dispatchEvent(new MiniEvent("click")); });
    return pay.mock.calls.length;
  };
  keepMarketPlace({ place: "hire", role: "buying" });
  await act(async () => root.render(createElement(MarketPane)));
  Object.assign(panel, { scrollTop: 640 });
  await act(async () => selectMarketJob({ jobId: "job_1", role: "buying" }));
  expect((panel as unknown as { scrollTop: number }).scrollTop).toBe(0);
  expect([await press("Approve and pay", 10_000), await press("Approve and pay", 10_699), await press("Approve and pay", 10_700)]).toEqual([0, 0, 1]);
  // Who goes to Jobs with a press of their own need not wait.
  await press("Hire", 11_000);
  await press("Jobs", 11_100);
  expect(await press("Approve and pay", 11_110)).toBe(2);
  await act(async () => root.unmount());
});
