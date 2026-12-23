/** Where Market opens when the person clicks one of its system notifications. */
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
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
vi.mock("./MarketJobs.js", () => ({ MarketJobs: () => null, isOpenJob: () => false }));
vi.mock("./WaitingForYou.js", () => ({ useWaitingRows: () => ({ rows: [], count: 1 }), WaitingList: () => null }));

afterEach(() => { resetOpenJobsMemoryForTest(); vi.unstubAllGlobals(); });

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
