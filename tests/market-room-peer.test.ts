import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { RoomPeer } from "../src/renderer/src/components/market/RoomPeer.js";
import type { AgentView } from "../src/vendor/agenc-wallet/types.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

afterEach(() => vi.unstubAllGlobals());

it("keeps hosted pairing optional and verifies only the selected seller on request", async () => {
  const dom = installMiniDom();
  const peer = vi.fn(async (_action: string, _request?: unknown) => ({}));
  dom.window.agenc = { marketRoomPeer: peer };
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  const click = (name: string) => act(async () => {
    box.querySelectorAll("button").find(node => node.textContent === name)!.dispatchEvent(new MiniEvent("click"));
  });
  const enter = (node: MiniElement, value: string) => act(async () => {
    node.value = value;
    node.dispatchEvent(new MiniEvent(node.localName === "select" ? "change" : "input"));
  });
  try {
    await act(async () => root.render(createElement(RoomPeer, {
      agents: [{ id: "demo", name: "Mock seller" } as AgentView], noLocalRoom: true,
    })));
    expect(box.textContent).toContain("You can still hire here");
    expect(peer).not.toHaveBeenCalled();
    await click("Do paid work on another computer");
    expect(peer.mock.calls).toEqual([["status"]]);
    expect(box.textContent).toContain("Mock seller");
    const select = box.querySelector("select")!;
    const invitation = box.querySelector("textarea")!;
    await enter(select, "demo");
    await enter(invitation, "incomplete-test-input");
    await click("Verify and pair");
    expect(box.textContent).toContain("Paste the complete room invitation");
    expect(box.textContent).not.toContain("incomplete-test-input");
    await enter(invitation, '{"sample":true}');
    expect(peer.mock.calls).toEqual([["status"]]);
    await click("Verify and pair");
    expect(peer.mock.calls).toEqual([["status"], ["pair", { agent: "demo", invitation: { sample: true } }], ["status"]]);
    expect(box.textContent).toContain("Room verified and paired.");
    expect(invitation.value).toBe("");
    await enter(invitation, '{"sample":true}');
    peer.mockRejectedValueOnce(new Error("invalid private-test-input"));
    await click("Verify and pair");
    expect(box.textContent).toContain("Could not verify this room");
    expect(box.textContent).not.toContain("private-test-input");
    await click("Do paid work on another computer");
    await click("Do paid work on another computer");
    expect(box.querySelector("textarea")!.value).toBe("");
  } finally {
    await act(async () => root.unmount());
  }
});
