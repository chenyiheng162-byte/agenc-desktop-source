# Copies of Grok computers, and whole flows between them

A bench for AgenC in Grok Bot. It runs the finished programs, not parts of them: each computer has its own disk with
`/home/box`, its own processes, clock, network, displays and keyring. Both reach one local chain with the compiled
marketplace program and a stand-in for AgenC Market. A person types into terminals and a bot speaks to the connector.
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
| `--desktop DIR` | instead: put it together from this checkout and `--protocol` |
| `--protocol DIR` | an agenc-protocol checkout with its packages installed and `sdk-ts` built |
| `--program FILE` | the compiled marketplace program |
| `--faults` | also every fault at every step (about 210 runs, 25 minutes with 8 at once on a quiet machine). Without it: every journey once |
| `--only TEXT` | only runs with this text, for example `J15` or `sleep` |
| `--again` | keep the good rows of the last table in `--out`, run the others again |
| `--at-once 4`, `--pace 6` | runs side by side, and how many times as fast their world lives |
| `--bwrap genuine` | the computer's own bubblewrap instead of the stand-in, see below |
| `--releases DIR` | two test releases, for J13 (install, update, remove). How they are made stands in `bot/release.mjs` |

Two runs on their own around getting the package, each with its use in its first lines: `bot/package.mjs` goes from the
piped installer and the release page to an update and a removal in the middle of paid work, cut off by kill -9, a long sleep,
power off and no network. `bot/private.mjs` runs the message of a private version's page word for word.

One single run, with everything it says:

```
TALK=1 PROTOCOL=../agenc-protocol PROGRAM=program.so ARCHIVE=unpacked/agenc-market \
  node tools/bot-vm/bot/run.mjs '{"journey":"J15","at":"land TaskClaimed","who":"worker","what":"sleep"}'
```

`WIRE=worker` adds every request of that computer. A first run per archive types the set-up and keeps the disk in `/tmp/gb-kept`.

## What a run can say

- `journey`: J1 to J15 as in the contract, and L2 (two displays). `how` picks a branch, see `bot/journeys.mjs`. `LIFE` is a whole life on two computers in one
  piece, from the installation to the removal. `R` is one paid job between two accounts, step by step, with every word a script for the phone expects compared with what
  the screen or the answer says (`how`: `A` one job allowed in advance, `B` a yes for the exact claim, `B, first no`). `PAGE` plays the shorter page for the owner in its own order and with its sums (`A, key G last` and `B, key G last`).
  `IDLE` counts what waiting costs.
- `at`: a step the journey names, `land TaskCreated` (the moment a transaction lands, before anybody has seen that it did),
  `send TaskCreated` (the request that sends it), or `quote Pay` (the owner has the figures on the screen).
- `what`: `sleep` (all processes stop, the clock moves on by 3 hours), `short sleep`, `cut` (no network for 40 s),
  `off` (power gone, started again with the same disk), `kill run`, `kill wallet`, `kill chat`, `kill screen` (kill -9 of one part),
  `busy` (429 above a small budget), and for `send`: `lost` (every answer), `lost once`, `never lands`. `replaced`: Grok gave a new computer with the files of the old one,
  installed programs are gone. `replaced older`: and the wallet's folder is as it was ten minutes before the step `from`.

Counted on the chain and in the wallets, never in the program's own records: one order, one claim, one delivery, one payment,
one piece of news on each side, and the money to the cent.
Every run also counts the requests each computer sent to Solana (`requests`), because the public address allows only so many a day.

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
- `lib/bench.mjs`: the world around the computers, its clock and the faults. `bot/hands.mjs`: the owner and the bot.

Time runs `pace` times as fast for everybody, and a sleep moves the clock on at once. Waiting costs little, work costs what it costs, so set-ups run at normal speed.

## Bubblewrap

By default `/usr/bin/bwrap` on such a computer is a stand-in (`lib/bwrap.py`). It gives a program the same view of the files and takes the
network and the environment away, but it is no wall. Where namespaces are allowed, run it once with `--bwrap genuine`. That was not possible where this was written.

## What it cannot show

The keyboard and the size of a phone, Grok's own rules for connectors, the marketplace's true limits per address, and a chain with other people on it.
The bench needs Linux on x86-64, Node.js 24.24.0, Python 3, a C compiler, `dbus-daemon` and `gnome-keyring-daemon`.
