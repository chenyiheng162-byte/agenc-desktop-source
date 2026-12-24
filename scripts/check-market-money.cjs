// Electron release check of Track A's cards against a private LiteSVM peer.
const { app, BrowserWindow, ipcMain } = require("electron");
const { buildSync } = require("esbuild");
const { fork } = require("node:child_process");
const { mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { once } = require("node:events");
const assert = require("node:assert/strict");

const dir = mkdtempSync(join(tmpdir(), "money-card-"));
const fixture = join(__dirname, "market-money");
const protocol = resolve(process.env.AGENC_PROTOCOL_DIR || resolve(__dirname, "../../protocol"));
app.setPath("userData", join(dir, "profile"));
app.disableHardwareAcceleration();
let peer;
const deadline = setTimeout(() => { peer?.kill(); app.exit(1); }, 90000);
app.whenReady().then(async () => {
  buildSync({ entryPoints: [join(fixture, "view.tsx")], bundle: true, platform: "browser", jsx: "automatic",
    loader: { ".svg": "file", ".png": "file", ".woff2": "file" },
    define: { "process.env.NODE_ENV": '"production"' }, outfile: join(dir, "view.js") });
  writeFileSync(join(dir, "index.html"), '<meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src \'self\'"><div id="root"></div><script src="./view.js"></script>');
  peer = fork(join(fixture, "peer.mjs"), [], { execPath: process.env.AGENC_TEST_NODE || "node",
    env: { ...process.env, AGENC_PROTOCOL_DIR: protocol }, execArgv: [] });
  const [ready] = await Promise.race([once(peer, "message"), once(peer, "exit").then(() => { throw Error("Wallet fixture exited"); })]);
  assert.ok(ready.ready);
  let seq = 0;
  let signed, latest;
  ipcMain.handle("money-fixture", (_e, action, ...args) => new Promise((ok, fail) => {
    const id = ++seq;
    const receive = msg => {
      if (msg.id !== id) return;
      peer.off("message", receive);
      if (action === "confirm") signed = msg.state?.outcome?.signature;
      if (action === "retire") latest = msg.state?.history?.rows[0]?.signature;
      msg.error ? fail(Error(msg.error)) : ok(msg.state);
    };
    peer.on("message", receive);
    peer.send({ id, action, args });
  }));
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, preload: join(fixture, "preload.cjs") } });
  await win.loadFile(join(dir, "index.html"));
  // Executed in the visible renderer, exercising the actual form controls.
  const result = await win.webContents.executeJavaScript(`(async () => {
    const wait = async test => { for (let i=0;i<250;i++) { const v=test(); if(v)return v; await new Promise(r=>setTimeout(r,40)); } throw Error(document.body.innerText); };
    const section = name => document.querySelector('[aria-label="'+name+'"]');
    const button = name => Array.from(document.querySelectorAll("button")).find(b=>b.textContent.includes(name));
    const details = root => {
      const box = root.querySelector("details");
      const summary = box.querySelector("summary");
      if (summary.innerText !== "Details") throw Error("Missing Details");
      if (!box.open) summary.click();
      if (!box.open) throw Error("Details did not open");
      return box;
    };
    const receipt = root => {
      const lines = [...details(root).querySelectorAll("p,button")].map(e=>e.innerText).filter(t=>t.startsWith("Receipt "));
      const id = lines[0]?.match(/^Receipt (\\S+)$/)?.[1];
      if (lines.length !== 1 || !id) throw Error("Expected one nonempty receipt");
      return id;
    };
    const pendingText = "Transfer sent, waiting for the network.";
    const status = root => root.querySelector('[role="status"]')?.innerText;
    const transfer = await wait(()=>section("Transfer quote"));
    const amounts = [...details(transfer).querySelectorAll("p")].map(p=>p.innerText);
    for (const line of ["Your main balance gets 0.999995 SOL", "Network fee 0.000005 SOL", "Leaves your agent, at most 1 SOL"]) {
      if (!amounts.includes(line)) throw Error("Expected " + line + " in " + amounts);
    }
    button("Confirm transfer").click();
    await wait(()=>status(transfer) === pendingText);
    const pending = receipt(transfer);
    button("Reconnect wallet").click();
    const reopened = await wait(()=>section("Pending transfers"));
    if (status(reopened) !== pendingText || receipt(reopened) !== pending) throw Error("The reopened panel lost the pending receipt");
    button("Check status").click();
    await wait(()=>reopened.innerText.includes("Last checked") && !button("Check status").disabled);
    if (status(reopened) !== pendingText || receipt(reopened) !== pending) throw Error("Checking status changed the pending receipt");
    button("Retry signed transfer").click();
    await wait(()=>status(reopened)?.startsWith("Transfer confirmed. "));
    const confirmed = receipt(reopened);
    (await wait(()=>button("Leave a review"))).click();
    const text = await wait(()=>document.querySelector("textarea"));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(text,"Delivered the requested poem.");
    text.dispatchEvent(new Event("input",{bubbles:true}));
    (await wait(()=>!button("Sign and publish").disabled && button("Sign and publish"))).click();
    await wait(()=>section("Job review").innerText.includes("Verified creator review"));
    if (!section("Job review").innerText.includes("the provider's reputation on the marketplace")) throw Error("Missing settlement reputation");
    const score = section("Hired service").querySelector("select");
    score.value = "4"; score.dispatchEvent(new Event("change",{bubbles:true}));
    button("Review rating cost").click();
    (await wait(()=>button("Confirm rating"))).click();
    await wait(()=>section("Hired service").innerText.includes("4 of 5 stars"));
    button("Retire identity").click();
    await wait(()=>section("Contest registration").innerText.includes("confirmed. Credited"));
    const history = section("Money history");
    const first = history.querySelector("li button").textContent;
    button("Older").click();
    await wait(()=>button("Latest") && history.querySelector("li button").textContent !== first);
    button("Latest").click();
    await wait(()=>history.querySelector("li button").textContent === first);
    const entry = history.querySelector("li");
    const selected = receipt(entry);
    entry.querySelector("details button").click();
    const opened = await wait(()=>document.querySelector("output").textContent);
    return { pending, confirmed, selected, opened };
  })()`);
  assert.equal(result.pending, signed);
  assert.equal(result.confirmed, signed);
  assert.equal(result.selected, latest);
  assert.equal(result.opened, result.selected);
  console.log("Passed exact all, pending receipt, restart confirmation, creator review, settlement reputation, listing rating, stake credit and history receipt.");
  peer.disconnect();
  clearTimeout(deadline);
  app.exit(0);
}).catch(e => { console.error(e); peer?.kill(); clearTimeout(deadline); app.exit(1); });
