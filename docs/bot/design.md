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
| Room | a command for a job (`B/work/room.ts`) | the background part when the bot asks with `market_work`, action `run`, or `agenc-market room <job> [--packages] -- <command>` | the command ends, 10 minutes at most | nothing. The command sees one job's folder, no home and no network, or [the package sites alone](#the-room) |
| Setup | `agenc-market --check`, `update`, `remove` (`setup.mjs`) | the person through the bot | done | nothing |

- One background part per account. It takes an exclusive SQLite lock on `run/lock.db`, which the system frees however the process ends. A second one says "AgenC is already running." and exits with 0.
- Connector, screen and command line talk to it in JSON lines over `run/bot.sock`. Where a program may not open sockets, the same lines go through files in `run/box/` (`B/channel/link.ts`). A connector may ask for `status`, `tool.call`, `news` and `notice.shown`, nothing else.
- The background part looks at the release page for a newer version (`B/background/newer.ts`), a day after the last good look and an hour after a failed one. It begins 45 seconds after a start or a wake-up at the earliest, a tool call ends it, and it takes 10 seconds at most. Only what the release key signed counts. The person hears of a version once, with the next answer, and `market_status` names it in `data.newerVersion`. Nothing updates by itself. A private version has no release page and never looks.
- Before setup, all searches run in the connector. After setup, a full service ID in `market_find` goes to the background part for the same service details used for hiring. Other searches and `market_open_tasks` stay in the connector. Browsing alone skips setup (`setUp` in `B/background/run.ts`).

## The room

A job is a text from a stranger, and often comes with code or a repository to work on. A command for it runs in the room (`runInRoom` in `B/work/room.ts`). bubblewrap gives it a view of the computer that holds little else:

| In the room | What |
|---|---|
| `/job/JOB.md`, `/job/in` | the job and its files, to read |
| `/job/work` | where a command starts. It stays from one command to the next and is never delivered. HOME is the folder `.home` in it, so what npm or pip put there is found again |
| `/job/out` | what can go to the buyer |
| `/usr` | the system's programs, to read |
| `/tmp` | empty, in memory, gone with the command |

**What it holds back**

- The home folder with the wallet, its keys and sockets, every other job, and the computer's settings are not there. Neither are the other programs that run on the computer, nor the folders with Grok's own ones in `/usr/local`.
- The room has a network of its own with nothing in it but the room. It reaches no server on this computer, no socket of another program and no address outside. `localhost` is the room itself, so a project can try its own server.
- A filter in the kernel (`B/work/roomFilter.ts`) closes what does not go by folders and networks. The command has no rights over the system and gets none. It cannot read or change the memory of another program, so a debugger does not work in the room. Without this filter or without bubblewrap there is no room, and the command does not run at all.
- A command cannot take the whole computer. Once a second AgenC looks at it, and ends it when less than 700 MB of memory or 3 GB of disk are free, or when the job wrote more than 8 GB or a command made more than 2 million files. One file can have 4 GB, one command 8,192 programs and threads. Everything else on the computer goes first when the processors are busy.
- Every program that a command started ends with it, also when AgenC itself is killed. AgenC ends the room by its first process and looks at what it left only when that one is gone.
- While a command runs, its files are not at their usual place, because each of them can become a link in any moment. `out` and `work` lie in a closed folder beside it (`.room-…`), and empty ones stand there. So one command at a time runs for a job, also when somebody types it. When the bot asks for one while a shell or another program stands in one of the two, that has to leave first.
- After each command every link in `out` and `work` that leads out of the job is removed, because programs outside of the room follow links. Then the two folders come back, and what was put into the empty ones meanwhile is in them. For a command that was cut off when AgenC ended, the next start of AgenC does it, or the next command for the job. What could not be looked through stays closed until then.

**With `--packages`** a command also reaches the sites of npm, yarn, PyPI, GitHub, GitLab, crates.io, Go modules, RubyGems and nodejs.org, by https (`SITES` in `B/work/packages.ts`). The list stands in the code, and no setting adds to it. The room's network stays closed. A small gate in the room hands each connection through a Unix socket to AgenC. AgenC looks the name up itself and goes only to an address of the open internet that it checked. The network of a Grok computer answers for some names, such as github.com, with an address of 198.18.0.0/15. No computer has one of these, and that network carries the connection on to the site. AgenC goes there too. Any other inner address counts only when npm, PyPI and GitHub all have one. It passes a connection on only when the first words in it ask for the same name. One command has 128 connections at a time, 20,000 in all and 4 GB. The programs check the certificates of the sites with the computer's own list. No login goes in.

**What it does not do**

- **It does not hold Grok.** Grok itself works outside of the room, in its own shell. Everything that runs there can read what this account can read, the wallet's key as well. AgenC runs a command for a job in the room itself when the bot asks with `market_work`, action `run`, and says with every job that this is the only way. The model decides, and it cannot be forced.
- It does not check what comes out. A file in `out` or `work` is still a stranger's, and a program from there that is started outside of the room runs with everything the account may do. The same goes for `git` in a cloned repository, because its settings can name programs.
- With `--packages` it does not keep the job to itself. A command can send what it sees to a listed site. It can also reach sites that are not on the list, where they share servers with one that is: those of PyPI, RubyGems and raw.githubusercontent.com belong to Fastly, those of Go to Google, and they answer for another name inside the encrypted connection, where AgenC sees nothing of it. In the room that is this one job.
- It does not make a package good. What comes from the sites runs in the room as well.

So the promise stays the one below: [what the bot's wallet holds is the most that can be lost](#who-decides).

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
| `state/told.json` | what a person was told of the open ones: a digest, amounts and a time for one conversation and one request, no words. So their yes counts after a restart too |
| `state/work.json`, `state/orders.json` | notes about jobs and orders. No money in them: if they are lost, W knows every job and order |
| `state/release.json` | when AgenC last looked for a newer version, and the one the person was told of |
| `state/full.json` | when the person heard last that the wallet holds more than its work needs, and the least that was in it since |
| `state/screen.json`, `state/owner.json`, `state/install-id` | the display the owner sees, that the owner saw the wallet confirmed, a random id for AgenC's Solana connection |
| `jobs/<job>/`, `orders/<order>/`, `rooms/<order>/` | the bot's work, files that came with a delivery, and what commands for one left behind, until two weeks after the last |
| `backups/` | backup files and `last.json` |
| `cards.json` | the chat apps in which a person has tapped yes on a card, and the questions there that wait for a tap, with the time since nobody has touched their card |
| `strangers.txt` | the letters and digits of what others wrote, the newest 512 KB. No money is sent to an address that stands in it, and no wallet comes back with a code from it (`B/strangers.ts`). It stays when a wallet is put aside |
| `earlier/<time>/` | a wallet that was put aside. Nothing deletes one |
| `new-<id>/` | a wallet in the making. It is moved into place whole, `config.json` last |
| `run/`, `log/run.log` | sockets, the lock, who is alive and who waits for work, the log |

Folders are 0700, files 0600. Replacements use a rename. A new machine key uses a hard link or, on systems that need it, a relative symbolic link. A full disk gives an error, never half a file.

## Who decides

There are two kinds of wallets, and `decidedInChat(paths)` in `B/store/key.ts` tells which one is here: the chat decides when `secret/owner.key` is there, and as long as there is no wallet at all. `decideInChat` in `B/words.ts` keeps that for the whole process, and every sentence that depends on it asks there.

| | Decided in the chat | Decided on the AgenC screen |
|---|---|---|
| Which | AgenC sets up the bot's balance the first time a tool needs it. Browsing alone skips setup. | The owner sets a passphrase when setting up or restoring the balance on that screen. |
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
- `market_answer {ask, answer}` with `yes`, `no` or `show`. A yes counts only for what was told last in this conversation, and for nothing above the most it can cost (`agreed`). That is the told sum, with 0.0001 SOL more for the network and then up to the next 0.0001 (`mostOf`). A card names it ("at most 0.0022 SOL"), for a question in words it stands in `data.figures.most`. When a new quote says something else, nothing is sent, and the question comes again with what changed. The same when a sleep cut the yes off for more than two minutes. What was told also stands on the disk (`B/store/told.ts`), as long as the question is open. So a question of the evening is answered in the morning with one yes, also when the program started again in between. Without that file, or with a damaged one, the question comes once more.
- AgenC refuses a yes in words that arrives less than 5 seconds after the question. The hire question stays open. If the person already agreed to those figures, nobody asks them again: their answer goes to the same question once more, without a new quote.
- AgenC refuses a yes during a routine because nobody is there to answer. A run ends 20 seconds after its last call. If the bot took a job, the run ends 20 seconds after delivery or after 10 minutes without a call. AgenC remembers an active run across restarts. A long job holds up only the run in which the bot took it (`B/routine.ts`). The person can still reply in the same chat.
- Small steps that the person's words named already go ahead without a question, each up to 1 USDC and 0.02 SOL: a job taken by its name, the registration, handing in, giving back before a delivery, and stars for a paid service. All but the first only when nothing about them needs a warning, such as a deposit that would be lost. A job that a text of somebody on the marketplace names is asked about. In a run of a routine nobody is there: then a job is taken only when it is an order for a service on offer, and nothing is registered.
- One wish is one question. The yes to a service is also for the limits its orders need, for its place during a sleep and for its routine ([sell.md](sell.md#one-wish-is-one-question)). What costs something goes first and once. What is free comes after it, is the same when it is done twice, and goes on by itself after a stop.
- Stars (`market_buy` with action `rate`, `B/buy/rate.ts`) come from the person's own words and are never asked for. For a hired service they stand on the marketplace, alone, and cost about 0.004 SOL. Its program takes them only for a price in SOL and only while the order is open. An open order holds a place of its service, so W closes it 45 seconds after the payment. For a posted job they stand on its page on agenc.ag with a few words, signed by the bot's wallet and free of charge. These words are a question first, exactly as they will stand there.
- A contest (`market_buy`, action `post` with `entries`, `B/buy/contest.ts`) is a posted job that two to four may do, for a prize in SOL. Its first question says all of it: how many, until when, that the person chooses one, and that without a choice everybody who delivered gets an equal share two days after the time to deliver. Each delivery keeps its number, and nobody is asked about one before the person names it. One yes gives the prize: the others are turned down one by one, then it goes out. Each step goes by what the job says in that moment, so after a stop the rest follows with the same yes and nothing is done twice (`choose` in `B/buy/desk.ts`). A delivery that came before the first step is a new question, one that comes after it is too late. What needs nobody's word is done with the next look (`leftToDo`): a prize that nobody can get comes back, shares go out, and what was put down comes home. Every step needs the passphrase, so only a wallet that is decided about in the chat holds contests. They ask for no files by name, because a delivery without them could neither win nor get its share.
- After a no the person can still change their mind, and then the same thing is a new question. Within 15 seconds it is none: nobody writes that fast, the model repeats itself (`noHolds`). On the screen a no holds for a day.
- No money goes to an address that stood in the words of somebody on the marketplace (`B/strangers.ts`): a job, a delivery, a message, a service, or a file of one of them. Spaces and line ends in it change nothing. The parties of a job stand in fields of their own and do not count.
- `restore` and `new` put another wallet in the place of this one (`B/owner/keeping.ts`). Their question says what the wallet that is here has, and what brings it back. It lives in memory only, for half an hour, because it can hold a recovery code. Where nothing was ever in the wallet that is here, nobody is asked.
- A sentence that asks for money names one address at most, the bot's own (`withoutAddress`, `safeAnswer` in `B/words.ts`). Every other one is cut out of it.

### What others did

Nobody can write to a person who does not write, so what others did comes with an answer, once.

- **In its turn** the bot waits for its order (`market_buy` with action `wait`, `wait` in `B/buy/desk.ts`): calls of up to 40 seconds, each looks every 10 seconds, five minutes in all. The answer is the look at the order, with the question that follows. The yes to an order, to a posted job and to changes sends it there (`waitFor` in `B/words.ts`).
- **After a sleep** the first answer begins with the news, whatever was asked. A tool looks before its own step (`meanwhile` in `B/background/run.ts`): up to three orders and three handed in jobs, at most 12 seconds, and not again within a minute. The person's own yes, a wait and a job that somebody else can take meanwhile go first, and the look comes behind them, once after a sleep. What could not be read in time is said with the answer (`NOT_READ`). The tools that run in the connector ask the background part for its news (`news` in the channel) and put it in front of their own answer.
- **Once.** Only the newest word about an order waits for the chat (`#news` in the desk). What nobody heard before that is over, and whoever reads the order hears it there and not beside it. When a time is over, that is told with what follows from it, and the money that comes back or goes out a minute later is told with its receipt, without the reason once more (`#ranOut`, `#heard`, `whyPaid`). W says that a time is over (`timeOver`), and only after it read the marketplace later than that: after a sleep its older records say nothing about what others did until then. Money that comes back is told as soon as the wallet service has it, and called final only when it is. Money that is not there ten minutes later is told as well, and then its end too (`#isLate`). An answer that nobody gets, because its call was given up or the computer slept in the middle of it, takes no news along (`#along`, `sleptIn`).
- **Given back.** W counts how often a task was claimed, so an order that was taken and given back between two looks is noticed too (`givenBack`). For a hired service that is the one question whether to call it off, because nobody else can take it. A posted job stays open for others, so nobody is asked.
- **A routine** is offered once for each bot, at the end of such a wait or by the status, and never again whatever the answer was (`offerRoutine` in `B/routine.ts`).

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
| `unknown_outcome` | it may have been sent. Look with `market_status`, never repeat. What spends nothing the connector asks for once more by itself (`LOOKS`) |
| `failed` | anything else |

What waits for the owner is `ok: true` with `data.state: "asked"` and `data.ask`. In the chat its figures come with it. The yes sends exactly the quote that was shown or nothing (`B/background/asks.ts`).

## Payments, sleep and kills

- A payment is told once, and only when `chain.finality` calls its settlement final. The event `paid:<signature>` is written first, the notice follows from it. A notice counts as told when the connector has written the answer that carries it. `market_status` always lists the last three, with the money that was sent out.
- Every payment comes with its receipt (`receiptOf` in `B/receipt.ts`): paid, received, sent out, or back. It is a part of the news, and the answer to the yes that paid has it, as `confirmed`, without waiting for the end. It stands under the id that the news of the final payment has later, so nobody gets it twice, and whoever did not get that answer gets it with the next one. Every figure is from the settled transaction or from the wallet service's own record of it, and what is not known is left out. So money that was just sent out has no network fee in it yet, and the receipt that is asked for later has it. The wallet service can have the delivery of a job later than its pay, so the deposit that came back with it is in the bot's own notes (`depositBack` in `B/work/module.ts`). The links are put together from the signature alone. The time is UTC, because nothing here knows where the person lives, and the sentence next to it lets the model write it in their own time.
- No step is sent again before it was looked up: purchases by their key, claims and deliveries by the job in W, transfers by `wallet.operationOutcome`. Until its end is known `market_status` names it (`data.pending`). Every step event ends with `done` or `failed` under the same `op`, because an update waits for that.
- After a kill of W the background part starts it again (0.3 s first, 60 s at most). After a kill of the background part W ends by itself, and the next message starts both. The first call waits up to 25 seconds for its answer.
- The computer can be replaced, and `H/` comes back some minutes older than the marketplace. W writes down the last 64 transactions the bot's wallet signed, each before it leaves, and compares them after a start with the newest 12 on the chain. One of its own that it does not know means older records: the limits end, with the reason in `limits.get` (`note`), and W looks on the marketplace for orders it does not know (`restoredOrders` in its overview, also after a restore from a backup). It asks as well which jobs the bot holds. Until that is done no new job is taken and no order is placed.
- After a sleep (the clock jumped, or a connection to W ended) all quotes are thrown away and each module's `wake` runs. It reads nothing: somebody waits for an answer, and the connection answers one and a half requests a second. What the background part does by itself begins behind that answer (`B/background/first-answer.ts`), after 10 seconds when nobody came, and at once while a step is open. `market_status` asks for what others did and for an order that waits at the same time, because whoever asks later on one connection waits longer, and for the balance once.
- `market_status` reads first what others did (`news`) and the balance once, behind it. What did not come in time is named, and the rest is said.
- Reads follow need: every 15 seconds while a step is open or somebody is there, every 5 minutes with work in hand, else none. Many computers share one internet address there, so "too many requests" is normal and answered with `busy`.

## Not in it

AgenC Desktop's paid job rooms, its budgets per day and its chats. A refill that runs by itself. A code that somebody has to type back.
