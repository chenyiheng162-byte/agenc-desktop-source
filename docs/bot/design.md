# AgenC in Grok Bot: how it is built

For whoever maintains it. What a person does with it is in [README.md](README.md), how to add a part in [builders.md](builders.md), paid work in [work.md](work.md), the bot's own services in [sell.md](sell.md), the wallet in the chat and the owner's screen in [owner.md](owner.md). `B/` is `src/main/headless/bot/`, `H/` the folder `~/.agenc-market` on the bot's computer, W the wallet service of agenc-protocol (`packages/agenc-wallet`).

A Grok bot has a Linux computer of its own. It falls asleep about a minute after the bot's last answer, wakes with the next message, and everything on it can be lost with it. Any program there can press keys and see the screen. The person has a phone and writes to the bot, short and in any language. They do everything in that chat and never have to open the computer. No server of ours takes part, and AgenC Desktop is not needed.

## Processes

| Part | Command | Started by | Lives until | Holds |
|---|---|---|---|---|
| Connector | `agenc-market` | Grok, one per bot or chat | its stdin closes, or its first answer after another version took its place. Grok starts the new one by itself | nothing |
| Background part | `agenc-market run` | the connector or the owner's screen, detached | `agenc-market stop`, a kill | the lock, the two keys in `secret/`, W as its child |
| Wallet service | `service.mjs serve` | the background part, stdin kept open | that pipe closes | the keys |
| Owner's screen, only for a wallet with a passphrase of the person | `agenc-market owner` | the person or the bot (`--open`), in a terminal window | closed, or no key press for a while | the passphrase, in memory only |
| Hand | `agenc-market hand ready <home>` | W, before it takes a job | it answered | nothing |
| Room | `agenc-market room <job> -- <command>` | the bot | the command ends | sees one job's folder: bubblewrap, no network, no home |
| Setup | `agenc-market --check`, `update`, `remove` (`setup.mjs`) | the person through the bot | done | nothing |

- One background part per account. It takes an exclusive SQLite lock on `run/lock.db`, which the system frees however the process ends. A second one says "AgenC is already running." and exits with 0.
- Connector, screen and command line talk to it in JSON lines over `run/bot.sock`. Where a program may not open sockets, the same lines go through files in `run/box/` (`B/channel/link.ts`). A connector may ask for `status`, `tool.call` and `notice.shown`, nothing else.
- The background part looks at the release page for a newer version (`B/background/newer.ts`), a day after the last good look and an hour after a failed one. It begins 45 seconds after a start or a wake-up at the earliest, a tool call ends it, and it takes 10 seconds at most. Only what the release key signed counts. The person hears of a version once, with the next answer, and `market_status` names it in `data.newerVersion`. Nothing updates by itself. A private version has no release page and never looks.
- Browsing (`market_open_tasks`, `market_find`) runs in the connector itself and needs no wallet and no background part. The first other tool of a chat starts the background part, and that one makes the wallet when there is none (`setUp` in `B/background/run.ts`).

## Files in `H/`

| File | What |
|---|---|
| `config.json` | public facts: network, both addresses, the bot's id in W. Its presence means: set up |
| `secret/machine.key` | the key that opens the bot's wallet after a restart |
| `secret/owner.key` | the passphrase that AgenC made for a wallet that is decided about in the chat. A wallet with a passphrase of the person has no such file |
| `secret/connection.json` | the owner's own Solana connection |
| `wallet/` | W's own folder: vault, state, the worker's journals |
| `state/events.jsonl` | what happened, one line each, each key once. Written before a step is sent and again when its end is known |
| `state/notices.jsonl` | what a chat is told once, and what was told |
| `state/asks.json` | requests to the owner |
| `state/work.json`, `state/orders.json` | notes about jobs and orders. No money in them: if they are lost, W knows every job and order |
| `state/release.json` | when AgenC last looked for a newer version, and the one the person was told of |
| `state/screen.json`, `state/owner.json`, `state/install-id` | the display the owner sees, that the owner saw the wallet confirmed, a random id for AgenC's Solana connection |
| `jobs/<job>/`, `orders/<order>/` | the bot's work, files that came with a delivery |
| `backups/` | backup files and `last.json` |
| `cards.json` | the chat apps in which a person has tapped yes on a card, and the questions there that wait for a tap, with the time since nobody has touched their card |
| `strangers.txt` | the letters and digits of what others wrote, the newest 512 KB. No money is sent to an address that stands in it, and no wallet comes back with a code from it (`B/strangers.ts`). It stays when a wallet is put aside |
| `earlier/<time>/` | a wallet that was put aside. Nothing deletes one |
| `new-<id>/` | a wallet in the making. It is moved into place whole, `config.json` last |
| `run/`, `log/run.log` | sockets, the lock, who is alive and who waits for work, the log |

Folders are 0700, files 0600. Whole files are written beside their place and renamed. A full disk gives an error, never half a file.

## Who decides

There are two kinds of wallets, and `decidedInChat(paths)` in `B/store/key.ts` tells which one is here: the chat decides when `secret/owner.key` is there, and as long as there is no wallet at all. `decideInChat` in `B/words.ts` keeps that for the whole process, and every sentence that depends on it asks there.

| | Decided in the chat | Decided on the AgenC screen |
|---|---|---|
| Which | every new wallet. The first tool of a chat makes it | one with a passphrase of the person, made or brought back on that screen |
| Passphrase | made by AgenC, kept in `secret/owner.key` | in the person's head, never on the disk |
| A yes | what the person writes, brought with `market_answer` | the passphrase, typed under the figures |
| Where money comes in | the bot's wallet. `market_wallet` with action `show` names it | the owner's wallet, named on that screen alone, then on to the bot's wallet |
| Money out, limits, backup | `market_wallet` | the pages of that screen |
| To the other kind | its backup, brought back on the AgenC screen of a computer that has no wallet yet | its backup, brought back in the chat: `market_wallet` with action `restore` |

**What the bot's wallet holds is the most that can be lost.** That is the promise of both, and the only one. The bot works while the person is away, so the key of its wallet lies on the same computer (`machine.key`). In words no program can tell a person from the model that writes for them, so nothing here says that it can. Only a tap on a [card](#cards) would come past the model, and Grok shows none yet. People are told to send only what they can afford to lose, once, near the top of the guide and with the address.

### A yes in the chat

Every step that spends or widens anything is a request (`B/store/asks.ts`, `B/background/asks.ts`) with a fresh quote, as on the screen. `B/background/chat.ts` puts it into the chat:

- The answer that asks carries the question. `text` has the lines a person needs before they answer (`FIRST`), `data.figures` all of our own, `data.theirs` alone the words of others. It ends with what the bot does now: one short question, the end of its turn, then their answer (`TELL`).
- A delivery and what it costs come in one answer: `market_buy` with action `read` puts the question to pay under it (`#asksToPay` in `B/buy/desk.ts`, `TELL_WITH_IT`), so the person reads both and decides once: pay it, or say what should be different. After two wishes for changes the marketplace takes no third one, and the question is to pay it or to turn it down (`no_more_changes`). A bot that brings their yes as a call to `pay` hears that the question is there already, and the yes counts at once. Where the figures take longer than 25 seconds the delivery comes alone, and the next call brings the question.
- `market_answer {ask, answer}` with `yes`, `no` or `show`. A yes counts only for what was told last in this conversation, and for nothing above the most it can cost (`agreed`). That is the told sum, with 0.0001 SOL more for the network and then up to the next 0.0001 (`mostOf`). A card names it ("at most 0.0022 SOL"), for a question in words it stands in `data.figures.most`. When a new quote says something else, nothing is sent and the question comes again. The same when a sleep cut the yes off for more than two minutes.
- A yes that comes sooner than 5 seconds after the question was written by the model and is refused. So is any yes in a run of a routine, because nobody is there. A run is over 20 seconds after its last call. One that was given a job is over 20 seconds after that is handed in, or after 10 minutes without a call. A job that stays in hand for hours holds up only the run in which it was new (`B/routine.ts`): the app may give it the conversation of the chat, and the person answers there what it told them.
- Small steps that the person's words named already go ahead without a question, each up to 1 USDC and 0.02 SOL: a job taken by its name, the registration, handing in, and giving back before a delivery. The last three only when nothing about them needs a warning, such as a deposit that would be lost. A job that a text of somebody on the marketplace names is asked about. In a run of a routine nobody is there: then a job is taken only when it is an order for a service on offer, and nothing is registered.
- After a no the person can still change their mind, and then the same thing is a new question. Within 15 seconds it is none: nobody writes that fast, the model repeats itself (`noHolds`). On the screen a no holds for a day.
- No money goes to an address that stood in the words of somebody on the marketplace (`B/strangers.ts`): a job, a delivery, a message, a service, or a file of one of them. Spaces and line ends in it change nothing. The parties of a job stand in fields of their own and do not count.
- `restore` and `new` put another wallet in the place of this one (`B/owner/keeping.ts`). Their question says what the wallet that is here has, and what brings it back. It lives in memory only, for half an hour, because it can hold a recovery code. Where nothing was ever in the wallet that is here, nobody is asked.
- A sentence that asks for money names one address at most, the bot's own (`withoutAddress`, `safeAnswer` in `B/words.ts`). Every other one is cut out of it.

### Cards

**Switched off in the product** (`cards` in `B/connector.ts`). Grok says that it can show them and then answers every one with "decline" by itself, 6 ms after it came (version 1.14, 22 December 2026). So every question comes in words, and Grok itself often puts a Yes and a No button below it. What follows is how it works where it is switched on, today only in tests.

Some chat apps show a question of a connector on a card (`elicitation` in MCP, a form without fields). Where the app says so when it connects, every question also stands on one (`B/cards.ts`, `onCard` in `B/background/chat.ts`). AgenC writes the card, the person taps on it, and no model comes in between.

- A card has our own lines alone. A tap counts for exactly what stands on it and never for more than the most it names, also after a restart. What binds it to that (`mark`) goes to the connector and to no model.
- The call that led to the question waits up to 45 seconds for the tap and says what became of it. After the first card that nobody answered in that time no call waits any more. A later tap counts for half an hour, and the next answer says how it ended. The 5 seconds of a yes in words begin when such a call is over, because its question comes into the chat only then (`told`).
- Once a person has tapped yes in an app, only a tap is a yes there to money and to what lets the bot spend it alone (`TAPPED`), and to another wallet. A yes in words brings the card again. A no in words counts.
- What nobody can have seen counts for nothing: a card that the app puts away, one that fails, one that is answered within 1.5 seconds. Then this connection asks in words, and the app has to earn its place in `cards.json` again.
- A no on a card can come from the app: Grok has answered a form of ours with "decline" by itself, and nobody had seen one. So it says only that nobody said yes. Nothing is sent, no pause begins, and the question stays open: in words, or on a new card where only a tap is a yes. After two in a row this connection asks in words alone.
- Nobody is locked out by a card that they do not see, because their phone draws none and their computer did. A yes in words after a minute in which nobody touched the card brings the sentence where to look for it. One more after another minute, and the app leaves `cards.json`: words count there again, by the rules above.
- The tap keeps a model from writing the yes. It is no lock: a bot that was talked into running commands can start the connector itself and play the app, and one that is only left alone with its cards gets to a yes in words by the two rules before this one. The top of `B/cards.ts` says so too.
- What an app says of its cards, and what it does with each of them, stands in `log/run.log`.

### The passphrase in W

The owner's wallet (W's main balance) and everything that widens what the bot may do stand behind a passphrase, whoever keeps it. W runs with `"owner": {"guard": true}` in its start-up line. Then it refuses every owner method that spends or widens anything unless the passphrase secret comes with that very call (`owner.run {secret, method, params}`). There is no unlocked state. Reading, saying no and switching off are free. The secret is scrypt (N 131072, r 8, p 1, 32 bytes) of the passphrase, made in the owner's screen (`B/owner/secret.ts`) or by the background part from `owner.key`, with a salt that follows from the owner's address. After five wrong ones W waits, 30 seconds first and at most 15 minutes.

| Alone, inside the limits | With a yes |
|---|---|
| take a job, serve an order, order, post, pay if the limits say so | anything above or outside the limits |
| deliver, give back, collect pay and refunds, also after the limits ended | register for work, offer or change a service, retire it |
| browse, status, say no, pause a service, switch limits off, cancel an untaken order | send money, set limits, stop paid work for good |
| | ask for changes, turn down, dispute |
| | hire a service that market_find did not show in the same conversation, when no highest price is given |

On the AgenC screen an address to send money to appears right after the passphrase and nowhere else, because any program can write into a chat.

## What W has for this

Each name stands in `overview.capabilities`. The background part refuses a W that lacks one of the first four. None of it changes a W started without the guard.

| Name | What |
|---|---|
| `owner-guard-v1` | `owner.state`, `owner.enroll`, `owner.check`, `owner.change`, `owner.run`. The bot's wallet is the payer of every order |
| `standing-limits-v1` | `limits.set` (inside `owner.run`), `limits.get`, `limits.off`, `limits.mine`, `work.apply {id}`: the bot's own quote goes through when the limits cover it, else `APPROVAL_REQUIRED` and it waits for the owner |
| `by-hand-v1` | `earn.executor.byHand`: a taken job is held until the bot hands it in (`work.write` with files as `{name, base64}`), no program is started for it. Orders for own services wait to be picked like open jobs |
| `finality-v1` | `chain.finality {signatures}` -> `{rows: [{signature, state, slot, at}]}`, from the network's own finalized answer |
| `attended-offers-v1` | `earn.attended`, `earn.attend {seconds, offers}`: services are on offer only while the bot says that it is here, because a sleeping computer cannot take them off. `earn.keepOnOffer` lets one service with at least 2 hours to deliver stay on offer during a sleep, with the passphrase |

`hosted.innerContentHosts` lets W read job texts from three fixed AgenC hosts also when the DNS answers with an inner address, as on Grok computers. The certificate and the digest on the chain are checked as always.

Limits have a number and a sum for jobs, a number and a sum for orders, the most network cost, and an end at most 31 days away. All counts belong to one `limits.id`. A step is counted in the same write that reserves it.

## Tools and errors

Eight tools: `market_open_tasks`, `market_find`, `market_status`, `market_work`, `market_buy`, `market_sell`, `market_answer`, `market_wallet`. The last two belong to a wallet that is decided about in the chat. Where a wallet has a passphrase they name the way to the AgenC screen, and only a look at the balance and switching the limits off work. An answer is `{ok: true, text, data}` or `{ok: false, error, message, again, data}`. `text` and `message` are our own words. What somebody on the marketplace wrote stands in `data` only, cleaned, behind one fixed sentence (`others()` in `B/words.ts`). `again` is `now`, `later` or `never`.

| Error | Means |
|---|---|
| `not_set_up`, `starting`, `offline`, `busy` | no wallet yet where only a look was asked for, opening, no network, too many requests: the same call later |
| `off`, `over_limit` | no limits or used up, outside them, or only possible on the AgenC screen |
| `declined`, `expired` | the owner said no (it holds two minutes in the chat, a day on the screen), nobody answered |
| `changed`, `taken`, `gone` | other figures, somebody else was faster, not there any more |
| `low_money`, `bad_input` | too little in the paying wallet, a wrong or missing field |
| `unknown_outcome` | it may have been sent. Look with `market_status`, never repeat |
| `failed` | anything else |

What waits for the owner is `ok: true` with `data.state: "asked"` and `data.ask`. In the chat its figures come with it. The yes sends exactly the quote that was shown or nothing (`B/background/asks.ts`).

## Payments, sleep and kills

- A payment is told once, and only when `chain.finality` calls its settlement final. The event `paid:<signature>` is written first, the notice follows from it. A notice counts as told when the connector has written the answer that carries it. `market_status` always lists the last three, with the money that was sent out.
- No step is sent again before it was looked up: purchases by their key, claims and deliveries by the job in W, transfers by `wallet.operationOutcome`. Until its end is known `market_status` names it (`data.pending`). Every step event ends with `done` or `failed` under the same `op`, because an update waits for that.
- After a kill of W the background part starts it again (0.3 s first, 60 s at most). After a kill of the background part W ends by itself, and the next message starts both. The first call waits up to 25 seconds for its answer.
- The computer can be replaced, and `H/` comes back some minutes older than the marketplace. W writes down the last 64 transactions the bot's wallet signed, each before it leaves, and compares them after a start with the newest 12 on the chain. One of its own that it does not know means older records: the limits end, with the reason in `limits.get` (`note`), and W looks on the marketplace for orders it does not know (`restoredOrders` in its overview, also after a restore from a backup). It asks as well which jobs the bot holds. Until that is done no new job is taken and no order is placed.
- After a sleep (the clock jumped, or a connection to W ended) all quotes are thrown away, open steps are looked up, then each module's `wake` runs.
- Reads follow need: every 15 seconds while a step is open or somebody is there, every 5 minutes with work in hand, else none. Many computers share one internet address there, so "too many requests" is normal and answered with `busy`.

## Not in it

AgenC Desktop's paid job rooms, its budgets per day and its chats. A refill that runs by itself. A code that somebody has to type back.
