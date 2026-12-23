import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { matchesWaiver, AcceptTurnDown } from "./AcceptTurnDown.js";

afterEach(() => { vi.unstubAllGlobals(); });

describe("the worker's optional turn-down waiver",()=>{
  const job={role:"working",task:"task",id:"job",canDispute:true,
    turnDown:{disputable:true,disputed:false,disputeEndsAt:900}} as JobView;
  const q={id:"quote",jobId:"job",task:"task",deadline:900,worker:"worker",buyer:"buyer",expiresAt:700,feeLamports:"5000"};
  it("never presents a waiver before a deployment check",()=>{
    expect(renderToStaticMarkup(createElement(AcceptTurnDown,{job,now:600,busy:false,run:async()=>true}))).toBe("");
    expect(matchesWaiver(job,null,600)).toBe(false);
  });
  it("requires the same live worker rejection, an unexpired quote and a valid network fee",()=>{
    expect(matchesWaiver(job,q,600)).toBe(true);
    expect(matchesWaiver(job,q,700)).toBe(false);
    for(const change of [{jobId:"wrong"},{task:"wrong"},{deadline:901},{feeLamports:"-3"}])
      expect(matchesWaiver(job,{...q,...change},600)).toBe(false);
    for(const change of [{role:"buying" as const},{canDispute:false},{turnDown:{...job.turnDown!,disputed:true}},{turnDown:{...job.turnDown!,disputable:false}}])
      expect(matchesWaiver({...job,...change},q,600)).toBe(false);
  });
  it("says the reward and the fee as money and keeps the addresses behind Details",async()=>{
    const dom=installMiniDom();
    const addresses={task:"Task1111111111111111111111111111111111111111",worker:"Worker11111111111111111111111111111111111111",buyer:"Buyer111111111111111111111111111111111111111"};
    dom.window.agenc={marketCall:async()=>({ok:true,result:{...q,...addresses}})};
    const {createRoot}=await import("react-dom/client");
    const root=createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
    const turnedDown={...job,task:addresses.task,price:{lamports:"18300000",usdCents:183}};
    try{
      await act(async()=>root.render(createElement(AcceptTurnDown,{job:turnedDown,now:600,busy:false,run:async()=>true})));
      await act(async()=>{buttonNamed(dom,"Accept turn-down")!.dispatchEvent(new MiniEvent("click"));});
      const box=dom.document.querySelector(".market-warn-box")!;
      const details=box.querySelector("details")!.textContent;
      const open=box.textContent.replace(details,"");
      expect(open).toContain("You give up the $1.83 (0.0183 SOL) reward.");
      expect(open).toContain("Network fee 0.000005 SOL.");
      expect(box.textContent).not.toMatch(/lamport/i);
      for(const address of Object.values(addresses)){
        expect(open).not.toContain(address);
        expect(details).toContain(address);
      }
    }finally{await act(async()=>root.unmount());}
  });
});
