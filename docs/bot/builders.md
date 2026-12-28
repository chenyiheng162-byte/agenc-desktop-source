# AgenC in Grok Bot: how to build a part of it

Root: `src/main/headless/bot/` (`B/`). How it all fits together is in [design.md](design.md), the types are in `B/contract.ts`.

## A module
Your folder exports `module: BotModule` from `module.ts`. `B/registry.ts` already lists all modules, so replace the stand-in in your folder and leave the registry alone.

```ts
export const module: BotModule = {
  name: "buy",
  tools: [{ name: "market_buy", description: "...", input: { /* zod fields */ }, readOnly: false, run: async (ctx, args, call) => ... }],
  asks: [/* one AskHandler per kind of yes you need */],
  start: async ctx => { /* look up open steps, no sends */ },
  wake: async ctx => { /* after sleep: old quotes and deadlines are void. Somebody waits for an answer, so nothing is read here */ },
  news: async ctx => { /* read anew what waits for somebody else, for market_status. False: nothing does */ return inHand; },
  tick: async ctx => { /* move open steps on */ },
  pace: ctx => openSteps ? "quick" : inHand ? "slow" : "idle",
  status: async ctx => ({ orders: [...] }),
};
```

- `ctx.wallet` can do what an agent may. `ctx.reader` reads as the owner, says no and switches off. Everything else on it is refused by the wallet service. Money outside the limits goes out only inside `AskHandler.approve`, through its `run`.
- Throw `BotFailure(word, sentence, again)`. Wallet errors may go through as they are, the registry turns them into error words.
- Something that waits for the owner: `ctx.asks.open(...)`, then `return asked(ask, "The order is above the limits.")` from `B/words.ts`. In the chat the background part puts the figures of your `AskHandler.quote` behind that sentence and brings the answer to `approve` or `decline`. On the AgenC screen the sentence says where the owner answers. A module does the same for both.
- A look that brings its question along, such as a delivery with what paying for it costs, returns `{ ...asked(ask, sentence, data), unasked: seen }`. `seen` is the same answer without the question. The person gets it when there is nothing to ask any more, and first when the figures take long.
- The lines of a quote go into the chat and onto the card as they are. Only the ones a person needs before they answer stand in the text (`FIRST` in `B/background/chat.ts`), so a new kind of request without a row there tells all of them. A kind that spends money belongs into `TAPPED` as well. What somebody else wrote gets `theirs: true`, and `textBy: "bot"` only when the bot wrote `text`. `costs` and `warning` decide whether a small step goes ahead without a question (`small` in `B/background/chat.ts`), so both have to be complete. The last SOL in `total` is taken for what the network costs: a card says "at most" of it (`mostOf`). A price in SOL stands before it, as in "0.02 SOL and up to 0.0129 SOL".
- A sentence that differs between the chat and the screen asks `inChat()` from `B/words.ts` when it is said, never when the file is loaded.
- Words of other people: only through `others({ title, text })` into `data`. In `text` only `quoted(title)`.
- Amounts: `B/money.ts` (`words`, `sumWords`, `amountOf`). Short names: `shortId("order", jobId)` from `B/ids.ts`.
- Steps that must not overlap: `ctx.alone("orders", () => ...)`.
- Before a send: `ctx.events.add("step:" + key, { type: "step", ... })`. An event key is written once, ever.
- Payments are told by the background part (`B/background/receipts.ts`): `paid` and `spent` events and their notices. Do not announce money yourself.
- An ask whose answer was lost comes to `AskHandler.settle` until it is known.
- `low_money` says how much is missing, the registry adds where the money comes in: in the chat the bot's own address, else the AgenC screen. It cuts every other address out of a sentence that asks for money, and `bot.tool()` in tests fails when it had to. Only a tool with `addresses: true` is left alone, and none that brings words of others may have it.
- Before money goes to an address, ask `ctx.strange(address)`. True: it stood in the words of others, and nothing is sent.
- The bot's own wallet among the agents of a wallet is the one named in `config.agentId` (`ctx.agentId`), made with the scope `grok-bot`. Never take the first agent.
- `owner.enroll` of the channel works in tests only (`openBackground({ enroll: true })`). AgenC sets up the bot's balance the first time a tool needs it. Browsing alone skips setup. The owner can also set up a passphrase on the AgenC screen before using a tool that needs the balance.

## Testing against the genuine wallet service
`B/testing/world.ts` starts one local chain in its own process and as many wallets as you need, each a process with the genuine wallet service code. It needs a built agenc-protocol checkout beside this repository (or `AGENC_PROTOCOL_DIR`) with `packages/sdk-ts/testing-assets/agenc_coordination.so` (copy `shared/program-a6ac0bc2-v0.so`) and `npm run build` in protocol, marketplace-sdk, agenc-worker and agenc-wallet. Without it the tests skip and say what is missing.

```ts
const world = await startWorld();
const buyer = await world.party("buyer", { sol: 2, usdc: 50 });          // somebody else, wallet as in Desktop
const home = await world.enrolledHome({ sol: 1, usdc: 5 });               // a wallet with a passphrase, TEST_PASSPHRASE
const bot = await startBot(world, home, [module]);                         // its background part inside the test
await bot.mayWork(sampleLimits(world.now()));                              // registered for work, with limits
const job = await buyer.post({ request: "...", usdc: "1.00" });
const answer = await bot.tool("market_work", { action: "take", task: job.task });
await bot.yes(answer.data.ask);                                            // the owner's yes to the exact quote
expect(await world.market.count("ClaimTaskWithJobSpec", "bot")).toBe(1);   // counted on the chain
```
A wallet that is decided about in the chat, which is what people have (`B/testing/chat.ts`, `B/background/chat.test.ts`):
```ts
const { home, bot, talk, yes } = await newBot(world, { sol: 0.1, usdc: 3 });   // nobody set anything up, the first message made the wallet
const question = await talk("market_work", { action: "next" });               // state "asked", with the figures
await yes(question.data.ask);                                                  // the person read it first, that takes a moment
```
`CHAT_PRINT=1` with `--reporter=verbose` prints what the model reads and calls. A chat app with cards is `cardChat` in `B/testing/cards.ts`: the test reads the card and taps on it (`B/background/card.test.ts`).
The words of a process know one wallet. A test that made one like this ends with `decideInChat(false)`, or the next one in the same file speaks of the chat.

Faults: `world.killWallet(home.paths)`, `bot.stop()` and `startBot` again, `world.sleep(ms)`, `world.market.cut(true)`, `.busy(ms)`, `.loseAnswers(1)`, `.dropSends(1)`, `.finalize(false)`. `runBot` and `openChat` in `B/testing/bot.ts` start the real processes (`agenc-market run`, the connector) for kill -9 and sleep.
Afterwards: `await stopBots(); killProcesses(); await world.close();`

While the protocol checkout lacks the guard or the limits, `B/testing/stand-in.ts` plays what is missing with the same names and errors. It does not count orders for own services. A checkout with both is used as it is.

Found while building it:
- While a program runs for a claimed job, `work.write` and `work.quote` wait behind it. So nothing may run: the readiness check says no while a job is held (`B/work/hand.ts`), the service then keeps the job.
- After the buyer paid, a job can read `problem` for one look before `paid`. Look again, never treat it as the end.
- A quote of the wallet for work lives 5 minutes and not over a restart. A purchase approval lives 30 minutes and is saved.

## Running
```
npx vitest run src/main/headless/bot/<your folder>
npx vitest run --project files src/main/headless/bot --fileParallelism --maxWorkers=4   # everything
npx tsc --noEmit -p tsconfig.node.json
```
The archive: `npm run vendor:wallet:service` with `AGENC_PROTOCOL_DIR` at the commit that `packaging/wallet-service.json` names, then `node scripts/build-bot-market.mjs --preview`. The journeys on copies of Grok computers, with that archive and the genuine wallet service against a chain and a marketplace of their own, are in [tools/bot-vm](../../tools/bot-vm/README.md).
