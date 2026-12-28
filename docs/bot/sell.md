# A service of the bot: offer it, keep it on offer, do its orders

Code: `src/main/headless/bot/sell/`. An order is done like a job, so the rest is in [work.md](work.md). What is around both is in [design.md](design.md).

## In one minute
The bot proposes a service: a name, what the buyer sends, what the buyer gets, the price in USDC and the time to deliver. The person hears what everybody will read and what it costs, and says yes in the chat, or with their passphrase on the AgenC screen when the wallet has one.

In the chat that is one question and one yes for everything it takes to sell. After it the service is on offer, also while the computer sleeps, and a routine looks for its orders. A service without that is on offer only while the bot waits for orders with `market_work`, `action: wait`, which takes orders for its own services and nothing else. A search (`next`) keeps it on offer too, and takes any job that fits. The bot does one after the other, who ordered first is served first.

## One wish is one question
In the chat `offer`, `change` and `resume` look for everything that is still missing, and the question they lead to carries it (`Along` in `asks.ts`). On the AgenC screen each of these stays a step of its own.

| What | When | What the question says |
|---|---|---|
| Limits for the orders (`limits`) | when no order of this service could be taken by the ones that hold (`missingLimits` in `shop.ts`) | how many orders the bot takes without asking, until when, and the most it puts down for one and for all together. Nothing when they are enough |
| The place during a sleep (`asleep`, `instead`) | with `offer` and `resume`, unless the person wants it otherwise (`stays_on: false`), and with `change` and `stays_on: true` | that it is on offer also while the bot sleeps. When another service has the place, that this one is then on offer only while the bot waits |
| The routine | with the place | how often it looks: every 2 hours with 8 hours to deliver or more, every hour from 4, every 30 minutes below that |

- **The limits** (`withOrders` in `B/owner/limits.ts`) are for this service's orders alone: 10 orders until the end of a day in about a month, the deposit of one order for each, three of them out or lost at most, 0.05 SOL for the network. The wallet service counts every order for good, also a paid one. So it is not how many can be open at a time. Limits that hold already keep their end and what is left of them, because new ones begin every count again. What is over does not come back by this.
- They are no answer about other work. `next` still asks its usual question, and other limits that the person wishes for start from the usual figures and leave the service its orders.
- **The time to deliver** is a promise with the deposit behind it, so the question for a new service says it. It is 8 hours when nobody named one, and also for a service of one hour that goes back on offer. One hour is too short for a sleep. A bot that sends it by itself hears that, and the person is not asked.
- **A yes counts for all of it and for nothing else.** All of it is in the fingerprint. When something else is missing by the time of the yes, the question is over and the bot asks anew. Limits that are enough by then stay as they are. What it costs once is held by the most that was told, as everywhere in the chat, and not by the fingerprint: there is a network fee in it for every other service that is off offer in that moment.
- **An answer that wants something else**, such as "4 dollars" or "ok, but only while you are awake", is a new proposal and a new question. It ends the old one.
- After the yes the answer tells the bot to set the routine up at once, without asking again. One is enough for everything, so it sets up no second one.
- **The computer has to stay awake until the service is there.** The marketplace makes the place and checks the text, which takes about 45 seconds on AgenC's connection, and a Grok computer sleeps about a minute after the bot's last answer. So for five minutes after a yes `list` waits, up to 40 seconds for each call, until the service is on offer, and the bot tells the person then. A yes that takes longer than its call says that the same yes can be brought once more: it waits for the end of the first one.

The terms go first (`earn.offer`), because they are the only step that costs something, and are sent once. After them come the limits, then the place: the other service gives it up right before this one takes it. These are free and the same when they are done twice. So after a stop anywhere the service is there, off offer, and `list` says why, until the background part goes on with the rest by itself (`bring` and `goesOn` in `asks.ts`, called by `settle`). Nobody has to say yes again, and a yes that comes again hears how it ended. What the person wants in between wins over the rest of the older yes: everything turned off, other limits, `stays_on: false`, the service paused, or the place given to another one (`wantedSince`).

## The tool `market_sell`

| Action | What it does | Who decides |
|---|---|---|
| `list` | The services, whether each is on offer and why not, how many orders it takes at a time, the routines for one that stays on offer | |
| `offer` | Proposes a new service | the owner |
| `change` | Proposes a new price, new words, another time to deliver. The name and the category stay | the owner |
| `pause` | Takes a service off offer at once. An order that came before still has to be done | the bot alone |
| `resume` | Proposes to put it back. In the chat also for one that is off offer for another reason, with what is missing | the owner |
| `retire` | Proposes to take it off for good. Refused while an order for it waits or is being done | the owner |

The rules for a service are the ones of AgenC Desktop (`terms.ts` calls `marketOffers.ts` and `sellerToolTerms.ts`), the wallet service checks its own on top, and the marketplace checks the text before the first order can come. A proposal for the same service replaces the one that still waits, so the owner never sees an older one than the bot just named.

The request shows the price per order and the minimum service price in USDC when the quote includes it. It shows what the bot keeps after the marketplace takes its share. It also gives the delivery time and the number of orders the bot can have open. Check the deposit per order and what you pay now. The request shows what stays locked and what the bot can spend. It includes the public text. If the bot is short of money, the request says how much is missing. You can agree once the money is there.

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
| the limits are off, over, used up, without orders for services, or too small for the deposit | new limits. In the chat the next question about the service brings them, and `wait` asks for them |
| the bot's wallet lacks the deposit or SOL | money. In the chat the answer names the bot's wallet, else it is the page Money |

## How many orders at a time
Three can be open, from the order to the pay. A buyer may look at a delivery for a day, and the marketplace counts an order until then: with one place a delivered order would keep the next one away. One deposit is enough for all three, because it is back with a delivery before the next one goes out. When all places are taken, `list` says that waiting brings nothing until a buyer pays.

A service from before that has one place. With the AgenC screen `list` says so, and any change of it proposes three. Without the yes it stays as it is. In the chat no service is that old: one place has the one that stays on offer during a sleep, or that did.

## One service may stay on offer while the computer sleeps
One service at a time, with at least two hours to deliver, and with one order at a time. Nothing can take it off during a sleep. An order waits until the bot looks, so something has to wake the bot: a routine of the chat app. `market_status` looks for an order itself unless a bot waited for one in the last two minutes, and names it (`order_waits`). The service stays where it is when AgenC starts again, although its worker needs some seconds then. `stays_on: false` ends it at once, without a yes.

- **In the chat** `offer` and `resume` are for this unless the person wants it otherwise. The yes is for the routine too, moves the place when another service has it, and `list` has the routine in `data.routines`.
- **With the AgenC screen** only when the owner wants it (`stays_on: true` with `offer` or `change`), and not while another service has the place. After the yes the bot hears two routines to propose, one that watches the public page with the seller's services and one by the clock.

## An order at the wrong moment

| What happened | What becomes of it |
|---|---|
| It landed right before the service went off | It waits. The bot takes it when it is back, if 10 minutes of its time are left |
| Nobody took it | The buyer can cancel the order. The seller cannot cancel it for the buyer. |
| The limits or the money ended while it waits | The same. `list` says that it is not taken, and it can be once that is put right |
| The bot took it and cannot do it | It gives it back in the first hour, with the deposit. The buyer can then cancel at once |

The seller sets a delivery time of 1 to 24 hours. If the buyer leaves an order open and nobody takes it, the automatic refund normally follows the marketplace deadline. That can be later than the promised delivery time.

## Known limits
- The marketplace frees the place of a paid order when the buyer's wallet closes it. AgenC Desktop does so at once when the service is full. A buyer whose computer never comes back keeps the place: three of them fill a service, one fills the service that stays on offer during a sleep. `list` does not see that and says that it is on offer. `retire` and a new `offer` help, for the price of a new service.
- When the computer falls asleep less than 20 seconds after the last call, the services stay on offer until it wakes. It took about a minute on the computers that were measured.

## Tests
```
npx vitest run --project files src/main/headless/bot/sell
```
`sell.test.ts` has a wallet in memory: words, figures, every reason to be off offer, and in the chat the one question with a stop before and after every step of its yes. `one-question.test.ts` has the same with the genuine wallet service, killed after each of these steps. `journey.test.ts` uses `testing/world.ts`: the genuine wallet service on a local chain, with buyers that have a wallet of their own, sleeps of hours, a cut network and a killed wallet service. The rules of the wallet service are tested in agenc-protocol: `attended-service`, `attended-by-hand`, `orders-by-hand` and `while-asleep` in `packages/agenc-wallet/tests-e2e`.
