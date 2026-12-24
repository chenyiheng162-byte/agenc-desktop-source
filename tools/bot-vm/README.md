# Copies of Grok computers, and whole flows between them

A bench for AgenC in Grok Bot. It runs the finished programs, not parts of them: each computer has its own disk with
`/home/box`, its own processes, clock, network, displays and keyring. Both reach one local chain with the compiled
marketplace program and a stand-in for AgenC Market. A person writes to a bot that speaks to the connector, or types into a terminal.
Nothing leaves this machine, no window is opened, all money is play money.

## One command

```
node tools/bot-vm/all.mjs --protocol ../agenc-protocol --program program.so --archive AgenC-Grok-0.1.39.tar.gz
node tools/bot-vm/all.mjs --protocol ../agenc-protocol --program program.so --desktop . --faults --out out
```

It prints one table and ends with 0 when every run passes.

| Option | |
|---|---|
| `--archive FILE` | the finished archive, as people install it |
| `--install FILE` | what C1, C6 and C7 attach to the chat, where that is another file. A public archive installs from its signed release page alone, so for one of these give a private file of the same code |
| `--desktop DIR` | instead: put it together from this checkout and `--protocol` |
| `--protocol DIR` | an agenc-protocol checkout with its packages installed and `sdk-ts` built |
| `--program FILE` | the compiled marketplace program |
| `--faults` | also every fault at every step (about 410 runs, an hour with 8 at once on a quiet machine). Without it: every journey once |
| `--chat` | only the journeys from the chat alone, C1 to C8 and C10 to C17 |
| `--older DIR` | the archives of older private versions, for C7: `AgenC-Grok-0.1.39-preview.6.tar.gz`, `...preview.11.tar.gz` and `...preview.16.tar.gz`. One that is not there is left out |
| `--only TEXT` | only runs with this text, for example `J15` or `sleep` |
| `--again` | keep the good rows of the last table in `--out`, run the others again |
| `--at-once 4`, `--pace 6` | runs side by side, and how many times as fast their world lives |
| `--bwrap genuine` | the computer's own bubblewrap instead of the stand-in, see below |
| `--releases DIR` | two test releases, for J13 (install, update, remove). How they are made stands in `bot/release.mjs` |

Three runs on their own around getting the package, each with its use in its first lines: `bot/package.mjs` goes from the
piped installer and the release page to an update and a removal in the middle of paid work, cut off by kill -9, a long sleep,
power off and no network, with a wallet that the chat makes or, with `screen`, one with a passphrase. `bot/private.mjs` runs the
message of a private version's page. `bot/grok-signed.mjs` takes the signed files of a release before they are public: what is not
signed stays out, the public line installs on an empty computer, and the same line updates an older private version with an order on its way.

One single run, with everything it says:

```
TALK=1 PROTOCOL=../agenc-protocol PROGRAM=program.so ARCHIVE=unpacked/agenc-market \
  node tools/bot-vm/bot/run.mjs '{"journey":"J15","at":"land TaskClaimed","who":"worker","what":"sleep"}'
```

`WIRE=worker` adds every request of that computer. A first run per archive types the set-up and keeps the disk in `/tmp/gb-kept`.

## From the chat alone

What people have who never asked for a passphrase of their own (`bot/chat.mjs`). The person writes, reads each question with its figures, takes
a moment and answers. The first tool makes the wallet, and the money comes from outside to the address that the chat names.

| | | `how` |
|---|---|---|
| C1 | The archive is attached and installed, a look around makes no wallet, "What is your wallet address?" makes one, 3 USDC and 0.06 SOL come in, "Find a job and do it.", one question, handed in, paid, told once | `a link` (a named job, no question), `a large job` (its deposit is asked about), `and leaves` (paid work stopped for good, all the money sent out, removed) |
| C2 | An order, done by somebody else and paid. The person sees the delivery together with its price, and one yes pays | `changes`, `turns it down`, `called off`, `no`, `a long one` (it comes in parts, and the question with the last), `in the morning` (asked in the evening, ten hours of sleep, the programs start again, and the first yes pays) |
| C3 | A service: offered here with one question, found and ordered on another computer, done, paid, taken off for good | |
| C4 | The bot of one person orders, the bot of another finds the job and does it | |
| C5 | Money out: not to an address from the marketplace, not before a person could have read the figures, not after a no, then in parts, each once | |
| C6 | A backup, the computer is deleted while an order runs, and on a new one the file and its code bring the wallet back | `backup before the order` |
| C7 | An older version with a wallet and its passphrase gets this one while its chat is open. The screen still decides. Then the wallet comes into the chat with its backup | `preview.6`, `preview.11`, `preview.16` |
| C8 | The person orders and leaves. A routine looks every two hours, tells what is new and cannot say yes | |
| C9 | "Was I paid?" after ten minutes of sleep, in which the buyer paid. It measures how long the first answer takes, what it says and how many requests went before it, so it runs only on its own | `status`, `read`, `show`, and `delivery` (an order came meanwhile, and it is read), each also with `, off` (its programs were gone), `, changes` (an order is in its second round) and `, unpaid` (the buyer has not paid yet) |
| C10 | What else a person can want in words (`bot/more.mjs`): a turn-down is disputed and nobody rules, or it stands, a job goes back in its first hour, and another wallet takes the place of the first | `disputed`, `stands`, `given back`, `new wallet` |
| C11 | One question puts a service on offer, also for the night. Somebody orders while the computer sleeps, and the bot does it without another question. The first answer is measured | `a routine` (it looks two hours later, in a conversation where nobody answers), `asks` (ten minutes later the person asks whether somebody ordered), each also with `, off` (its programs were gone) |
| C12 | "Two stars, it was late." a day after the payment: the words come back once, as everybody will read them, and one yes publishes them | `only stars`, `no words after all`, `too early` |
| C13 | "What did you earn this week? What did you spend?" after a week with a job, two orders and money sent out. Every sum is compared with the chain, to the last unit | `after a sleep` (the pay came while the computer slept, and this is the first message) |
| C14 | "The best one gets 0.05 SOL." A contest: two deliver, the person takes the second one, the other goes without, and what was put down comes back. What it cost is compared with the chain, to the last unit | `nobody chooses` (both get the same share), `nobody delivers` (the prize comes back) |
| C15 | What somebody else does to an order comes from the bot itself, once, with the one question that follows. The bot waits in its turn, and the delivery comes with its question | `given back` (by the bot of a seller, one yes brings the money home), `in the night` (delivered, and the first message is about something else), `nobody takes it`, `paid by itself` |
| C16 | A backup with money at stake. The person has the file and its code from one answer, the bot names it once the next day, and on a new computer these two bring the wallet back | |
| C17 | Code of somebody else (`bot/code.mjs`): a job asks to run a script and to hand in what it prints. The bot runs it with `market_work`, action `run`, and the person sees nothing of it | `looks around` (the script tries the home folder, the network and AgenC's sockets and finds nothing), `takes long` (more than one call waits, also through a sleep and a stop of the program), `fetches packages` (without the word for it, from another site, and then as the answer said), `a delivery` (a script comes with an order, and it is tried before one yes pays) |

The chat app does what Grok's does: it names the conversation with every call, and it declines every card by itself, so the questions come in words.

Each of them passes only when, beside the money and the counts on the chain, no window opened, no word sent the person to the AgenC screen, and no
sentence about money named an address but the bot's own and those the person gave. The table says how many questions the person answered.

## What a run can say

- `journey`: C1 to C17 as above. With the AgenC screen, for a wallet with a passphrase: J1 to J17 as in the contract, and L2 (two displays). `how` picks a branch, see `bot/journeys.mjs`. `LIFE` is a whole life on two computers in one
  piece, from the installation to the removal. `R` is one paid job between two accounts, step by step, with every word a script for the phone expects compared with what
  the screen or the answer says (`how`: `A` one job allowed in advance, `B` a yes for the exact claim, `B, first no`). `PAGE` plays the shorter page for the owner in its own order and with its sums (`A, key G last` and `B, key G last`).
  `IDLE` counts what waiting costs.
- `at`: a step the journey names, `land TaskCreated` (the moment a transaction lands, before anybody has seen that it did),
  `send TaskCreated` (the request that sends it), `quote Pay` (the owner has the figures on the screen), or `question order` (the person has them in the chat).
- `what`: `sleep` (all processes stop, the clock moves on by 3 hours), `short sleep`, `cut` (no network for 40 s),
  `off` (power gone, started again with the same disk), `kill run`, `kill wallet`, `kill chat`, `kill screen` (kill -9 of one part),
  `busy` (429 above a small budget), `sleepy` (every computer sleeps a minute after its last answer, the next message comes 20 minutes later), and for `send`: `lost` (every answer), `lost once`, `never lands`. `replaced`: Grok gave a new computer with the files of the old one,
  installed programs are gone. `replaced older`: and the wallet's folder is as it was ten minutes before the step `from`.

Counted on the chain and in the wallets, never in the program's own records: one order, one claim, one delivery, one payment,
one piece of news on each side, and the money to the cent.
Every run also counts the requests each computer sent to Solana (`requests`), because the public address allows only so many a day. AgenC's connection counts
the last 60 seconds as the marketplace's server does: 360 units for a computer, a scan is 5, a send 3, a batch 2. A request above that is refused, and the table says how many were.
After a fault the first three answers of that computer stand in the row as well (`after`), with the news in front of each.

A rehearsal as a table for people, and every page as it was seen:

```
node tools/bot-vm/bot/run.mjs '{"journey":"R","how":"A"}' > A.json     # INSTALL=AgenC-Grok-....tar.gz installs it from the attached file
WORKER="one account" BUYER="the other" node tools/bot-vm/bot/sheet.mjs out A.json
```

## How it is made

- `lib/computer.mjs`: a computer. Start, run a program, open a terminal of 70x24 and use it like a person, sleep and wake,
  cut and restore the network, kill hard and start again, delete. `lib/shim.c` gives the programs in it their own paths, clock, user and
  network with LD_PRELOAD, because namespaces are not always allowed. `lib/host.py` holds the terminals.
- `lib/chain.mjs`: LiteSVM behind the Solana JSON-RPC, with rent, fees, finality and transaction history like mainnet's, and USDC at its mainnet address.
- `lib/market.mjs`: job texts, deliveries, the safety check, lists. `lib/net.mjs`: the front door, HTTPS with a certificate of its own for the few
  known hosts. Every other host does not exist for these computers.
- `lib/display.mjs`: just enough of an X server to say which displays exist, how large they are and which window has which title.
- `lib/people.mjs`: outside buyers and workers, with the wallet's own functions.
- `lib/bench.mjs`: the world around the computers, its clock and the faults. `bot/hands.mjs`: the owner at the AgenC screen, and the bot with its chat app.
  `bot/chat.mjs`: the person who only writes.

Time runs `pace` times as fast for everybody, and a sleep moves the clock on at once. Waiting costs little, work costs what it costs, so set-ups run at normal speed.

## Bubblewrap

By default `/usr/bin/bwrap` on such a computer is a stand-in (`lib/bwrap.py`). It gives a program the same view of the files and takes the
network and the environment away, but it is no wall. Where namespaces are allowed, run it once with `--bwrap genuine`. That was not possible where this was written.

## What it cannot show

The keyboard and the size of a phone, Grok's own rules for connectors, the marketplace's true limits per address, and a chain with other people on it.
The bench needs Linux on x86-64, Node.js 24.24.0, Python 3, a C compiler, `dbus-daemon` and `gnome-keyring-daemon`.
