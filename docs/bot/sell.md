# A service of the bot: offer it, keep it on offer, do its orders

Code: `src/main/headless/bot/sell/`. An order is done like a job, so the rest is in [work.md](work.md). What is around both is in [design.md](design.md).

## In one minute
The bot proposes a service: a name, what the buyer sends, what the buyer gets, the price in USDC and the time to deliver. The person hears what everybody will read and what it costs, and says yes in the chat, or with their passphrase on the AgenC screen when the wallet has one. From then on the service is on offer while the bot waits for orders with `market_work`, `action: wait`. That takes orders for its own services only. A search (`next`) keeps the service on offer too, and takes any job that fits. The bot does one after the other, who ordered first is served first.

## The tool `market_sell`

| Action | What it does | Who decides |
|---|---|---|
| `list` | The services, whether each is on offer and why not, how many orders it takes at a time, the routines for one that stays on offer | |
| `offer` | Proposes a new service | the owner |
| `change` | Proposes a new price, new words, another time to deliver. The name and the category stay | the owner |
| `pause` | Takes a service off offer at once. An order that came before still has to be done | the bot alone |
| `resume` | Proposes to put it back | the owner |
| `retire` | Proposes to take it off for good. Refused while an order for it waits or is being done | the owner |

The rules for a service are the ones of AgenC Desktop (`terms.ts` calls `marketOffers.ts` and `sellerToolTerms.ts`), the wallet service checks its own on top, and the marketplace checks the text before the first order can come. A proposal for the same service replaces the one that still waits, so the owner never sees an older one than the bot just named.

The request shows the price, what the bot gets after the share of the marketplace, the time to deliver, how many orders can be open, the deposit for an order, what is paid now, what is locked, what stays ready in the bot's wallet, and the public text. When the bot's wallet lacks something, the request says what, and takes no yes before it is there.

## When a service is on offer
The marketplace leaves a service on offer until its seller takes it off with a transaction of its own, also when nobody has heard of the seller for a month. A Grok computer falls asleep about a minute after the bot's last answer, without a word to its programs. So a service has to be off before that.

- `shop.ts` looks every second whether a bot waits in `market_work` (`wait` or `next`), or did within the last 20 seconds. While it does, it tells the wallet service so (`earn.attend`, for 28 seconds each time, said again 10 seconds before the end). The wallet service puts the services on offer and takes them off when that word ends, also when this process is gone.
- After a sleep everything is late at once: the wallet service sees the gap in the clock and takes the services off before it does anything else.
- Each change is one transaction, usually 0.000005 SOL.

A service is off offer, and `list` says why, while

| Reason | What helps |
|---|---|
| nobody waits for orders | the bot calls `market_work` with `wait` |
| the bot has a job in hand | the delivery |
| the limits are off, over, used up, without orders for services, or too small for the deposit | new limits. In the chat `wait` asks for them |
| the bot's wallet lacks the deposit or SOL | money. In the chat the answer names the bot's wallet, else it is the page Money |

## How many orders at a time
Three can be open, from the order to the pay. A buyer may look at a delivery for a day, and the marketplace counts an order until then: with one place a delivered order would keep the next one away. One deposit is enough for all three, because it is back with a delivery before the next one goes out. When all places are taken, `list` says that waiting brings nothing until a buyer pays.

A service from before that has one place. `list` says so, and any change of it proposes three. Without the yes it stays as it is.

## One service may stay on offer while the computer sleeps
Only when the owner wants it (`stays_on: true` with `offer` or `change`), for one service, with at least two hours to deliver, and with one order at a time. Nothing can take it off during a sleep. An order waits until the bot looks, so something has to wake the bot: after the yes the bot hears two routines to propose, one that watches the public page with the seller's services and one by the clock. When nobody looked for two minutes, `market_status` sends the bot to `market_work`, because only that sees a new order. `stays_on: false` ends it at once, without a yes.

## An order at the wrong moment

| What happened | What becomes of it |
|---|---|
| It landed right before the service went off | It waits. The bot takes it when it is back, if 10 minutes of its time are left |
| Nobody took it | The buyer can cancel at any time and has the price back at once. Without that the buyer's wallet cancels when the time to deliver ends |
| The limits or the money ended while it waits | The same. `list` says that it is not taken, and it can be once that is put right |
| The bot took it and cannot do it | It gives it back in the first hour, with the deposit. The buyer can then cancel at once |

The seller cannot send the price of an order back that nobody took. Only the buyer can. So the time to deliver, 1 to 24 hours, is also the longest a buyer waits.

## Known limits
- The marketplace frees the place of a paid order when the buyer's wallet closes it. AgenC Desktop does so at once when the service is full. A buyer whose computer never comes back keeps the place: three of them fill a service, one fills the service that stays on offer during a sleep. `list` does not see that and says that it is on offer. `retire` and a new `offer` help, for the price of a new service.
- When the computer falls asleep less than 20 seconds after the last call, the services stay on offer until it wakes. It took about a minute on the computers that were measured.

## Tests
```
npx vitest run --project files src/main/headless/bot/sell
```
`sell.test.ts` has a wallet in memory: words, figures, every reason to be off offer. `journey.test.ts` uses `testing/world.ts`: the genuine wallet service on a local chain, with buyers that have a wallet of their own, sleeps of hours, a cut network and a killed wallet service. The rules of the wallet service are tested in agenc-protocol: `attended-service`, `attended-by-hand`, `orders-by-hand` and `while-asleep` in `packages/agenc-wallet/tests-e2e`.
