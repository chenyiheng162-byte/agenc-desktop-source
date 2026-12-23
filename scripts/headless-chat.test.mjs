import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
const file = fileURLToPath(new URL("../out/agenc-web/market.mjs", import.meta.url));

for (const decision of ["accept", "decline", "cancel", "unsupported", "url", "error"]) {
  test("headless chat approval rehearsal " + decision, async t => {
    const form = !["unsupported", "url"].includes(decision);
    const client = new Client({ name: "test", version: "1.0" },
      { capabilities: form ? { elicitation: { form: {} } } : decision === "url" ? { elicitation: { url: {} } } : {} });
    let count = 0;
    if (form) client.setRequestHandler(ElicitRequestSchema, async ({params}) => {
      count++;
      assert.equal(params.mode, "form");
      assert.deepEqual(params.requestedSchema.properties, {});
      assert.match(params.message, /Practice only/);
      if (decision === "error") throw Error("dialog closed");
      return { action: decision, ...(decision === "accept" && {content:{}}) };
    });
    const transport = new StdioClientTransport({command:process.execPath,args:[file,"--chat"],
      env:{HOME:join(process.cwd(),"out","no-test-wallet")}});
    t.after(() => client.close());
    await client.connect(transport);
    const {tools} = await client.listTools();
    assert.ok(tools.every(tool => ["market_open_tasks","market_find","market_card_demo"].includes(tool.name)));
    const demo = view => client.callTool({name:"market_card_demo",arguments:{view}});
    const example = await demo("jobs");
    assert.match(example.content[0].text, /0\.95 USDC/);
    const holds = await demo("holds");
    assert.match(holds.content[0].text, /Held in 1 job/);
    assert.equal(count,0);
    const reply = await demo("approval");
    assert.equal(count,form ? 1 : 0);
    assert.deepEqual(reply.structuredContent, {simulation:true,paid:false,
      outcome:!form?"unsupported":decision==="error"?"unavailable":decision});
    assert.ok(reply.content[0].text.includes("Practice") || reply.content[0].text.includes("No practice"));
    assert.equal((await demo("pay")).isError,true);
    assert.equal(count,form ? 1 : 0);
  });
}

for(const selection of ["Approve","Deny","cancel","missing","invalid"]){
  test("a practice choice requires an explicit response, "+selection,async t=>{
    const client=new Client({name:"test",version:"1.0"},{capabilities:{elicitation:{form:{}}}});
    let shown=0;
    client.setRequestHandler(ElicitRequestSchema,async({params})=>{
      shown++;
      assert.equal(params.mode,"form");
      assert.deepEqual(params.requestedSchema.required,["decision"]);
      const field=params.requestedSchema.properties.decision;
      assert.deepEqual(field.enum,["Approve","Deny"]);
      assert.equal(field.default,undefined);
      if(selection==="cancel")return {action:"cancel"};
      return {action:"accept",content:selection==="missing"?{}:{decision:selection}};
    });
    t.after(()=>client.close());
    await client.connect(new StdioClientTransport({command:process.execPath,args:[file,"--chat"],
      env:{HOME:join(process.cwd(),"out","no-test-wallet")}}));
    const reply=await client.callTool({name:"market_card_demo",arguments:{view:"choice"}});
    const outcome=selection==="Approve"?"accept":selection==="Deny"?"decline":selection==="cancel"?"cancel":"unavailable";
    assert.deepEqual(reply.structuredContent,{simulation:true,paid:false,outcome});
    assert.equal(shown,1);
  });
}
