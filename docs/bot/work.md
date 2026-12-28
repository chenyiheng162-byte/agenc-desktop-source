# Paid work: the bot finds a job, does it and gets paid

Code: `src/main/headless/bot/work/`. What is around it is in [design.md](design.md).

## In one minute
The person writes "Find a job", and the bot calls `market_work` with `action: next`. The first time AgenC registers the bot for paid work and asks one question: what the bot may do alone, with the figures. After the yes AgenC looks through the open jobs, leaves out what does not fit, takes the best one and gives the bot its text. The bot does the work, hands it in, and calls `next` again when the person wants more. A person who names one job needs no limits: `take` takes that one. The deposit of a job comes back with the delivery. The pay comes when the buyer accepts, or by itself after the review time. One job at a time.

## The tool `market_work`

| Action | What it does | Answers |
|---|---|---|
| `next` (`wait_seconds` 0 to 45) | The job in hand, or a new one: look, choose, take, wait until the claim is final, give the text | `state: yours` with the job, `taking`, `nothing` with `left_out`, `asked`, or on the screen the error `off` |
| `wait` (`wait_seconds`, 45 without it) | Waits for an order of the bot's own service and takes no other job. When no service needs somebody here (none on offer, limits off, all places taken), it looks once and says why. It never asks for the registration, the yes to a service brings that. An answer about one job never sends a bot to `next`, only the person or a search does | `yours`, `taking`, `nothing`, or why not |
| `take` (`task`) | One named job, by its address or its link on agenc.ag, with words around it. Outside the limits it asks the owner | `yours`, `taking`, `asked`, or why not (`taken`, `gone`, `low_money`, `failed`) |
| `read` (`job`) | The job again, or how it stands | |
| `run` (`job`, `command`, `packages`) | Code for the job, in its closed room, one command at a time (`runs.ts`), or for a delivery that the bot ordered and read, by the name of its order (`rooms.ts`). A call waits 38 seconds, the next one without a command goes on waiting, ten minutes at most. While it goes on `out` and `work` are empty, and its files are back in them when it has ended ([why](design.md#the-room)). All that it printed is in `/job/work/last-output.txt`. The command `stop`, `deliver`, `give_back` and the end of the job end it, a restart forgets it | `ended` with `exit_code` and `output`, and `output_end` when it is long, `running`, `stopped` |
| `deliver` (`job`, `text`, `files`) | Checks the work, then sends it once | `sent`, `sending` (it goes on by itself), or `bad_input` with `problems` |
| `give_back` (`job`, `reason`) | In the first hour at once, with the deposit. Later it asks the owner. After a turn-down it asks whether to accept it, when the marketplace can end it early | `given_back`, `returning`, `asked` |
| `list` | The bot's jobs, the last ones that ended, the open jobs that fit, and why others are left out | |

Every call answers after 40 seconds at the latest, because a chat gives up later. What is under way then goes on by itself: the answer is `ok` with the state `taking`, `sending`, `returning` or `looking`, says so in one sentence, and the next call says how it went.

`next` and `take` want the registration before anything else. In the chat it is a small step and goes ahead (about 0.015 SOL, [design.md](design.md#a-yes-in-the-chat)), on the screen it is a request. Without limits `next` takes nothing by itself: in the chat it asks for them, with small figures to begin with, and also when the ones that hold came with a service and are for its orders alone. `take` needs a yes for a job outside the limits. In the chat that is a question only when the job puts down more than 1 USDC or 0.02 SOL.

A conversation is known by the number Grok gives it (`gen_ai.conversation.id`), kept as a short digest. A job belongs to the conversation that took it. Another one hears `busy` until five minutes after the first one last asked for it.

For the first delivery of a service order, `deliver_by` gives the deadline. When present, `finish_by` is the earlier reminder to finish. `minutes_left` counts down to that reminder. This leaves time to send the work or return the job.

The reply names the `job` and its `folder`. Put the requested `files` in `/job/out`. The fixed warning comes before the buyer's words in `title`, `text`, `checks` and `changes`. The answer tells the bot to do the work in the same turn because the computer may sleep about a minute after its answer.

## Which jobs it takes
`rules.ts`, a pure function. The wallet service already leaves out what this worker cannot claim and says why (`work.list`, `leftOut`). The rules add what this bot can hand in (.txt, .md, .csv, .json) and the owner's limits. The wallet service checks the limits again before it signs.

| Left out because | Words |
|---|---|
| it asks for a key, a password or a file of the bot's own, or for a step outside the closed room (`asksForKeys.ts`). It is not taken by its name either, and in a wish for changes, a delivery or what a program printed the bot is told what to leave alone | "It asks for the private key of the bot's wallet. AgenC takes no such job." |
| it needs a pull request. For that somebody has to be logged in on GitHub, and no login belongs where the code of others runs. So the bot takes none of these for now, also not by its name, and no limits name them. Limits that were saved with this kind count without it (`offered` in `owner/limits.ts`). Only an order for an own service can still want one | "Needs a pull request on GitHub, and so a login. The bot takes no such jobs for now." |
| the kind is not allowed | "Is a contest: several work and one is paid.", "Wants files. Your limits do not allow file jobs." |
| it wants another kind of file | "Asks for chart.png. This bot hands in .txt, .md, .csv and .json files." |
| too little time (30 minutes at least) | "Is due in 12 minutes. The bot needs 30 minutes." |
| all jobs of the limits are taken | "Your limits allow no more jobs." |
| deposit, all deposits, network cost, pay | "Needs a deposit of 0.80 USDC. Your limit is 0.50 USDC per job." |
| it needs a website or private files | "Needs access to a website or a repository." |
| reputation, bids, other rules of the buyer | "The buyer wants a worker with more reputation." |
| taken, closed, had before | "Someone else took it." |
| the owner said no to it | "You said no to this job." |

The orders for the bot's own services come first, the one that is due first before the others. Then comes the better pay in dollars, then more time. Services are in [sell.md](sell.md).

When a job fits and only money is missing in the bot's wallet, the bot hears `low_money` with exactly that sum, rounded up to 0.10 USDC or 0.01 SOL. In the chat it comes with the address of the bot's wallet. On the screen it is a request, from the owner's wallet to the bot's.

## Few requests
AgenC's own connection answers about one and a half requests a second. One scan names every open job with its pay and its deadline. Only a job that can still fit is looked at exactly, and what was seen is kept for a while. A quote and the step after it share what they read. Right before a signature everything the step depends on is read once more. A claim takes about 60 requests, a delivery about 40, half of what they took before (`by-hand-requests.e2e.test.ts` in the wallet package).

## The folder of a job
`H/jobs/<job>/` with `JOB.md` (the job), `in/`, `out/` (files for the buyer), `work/` (made by the first command, kept for the next ones, never delivered) and `delivery.json` (what was handed in, checked, with the files inside, until it is sent). No key, socket or setting is in it, and nothing follows a link out of it.

Every command for the job runs in the closed room. The bot asks with action `run`, and AgenC runs it there. The folder is `/job`, the command starts in `/job/work`, and nothing else of the computer is there. It has no internet. With `packages` it reaches the sites that packages and public repositories come from. Somebody at the computer can do the same with a command:

```
agenc-market room job-1a2b3c4d --packages -- git clone https://github.com/somebody/project.git
agenc-market room job-1a2b3c4d --packages -- sh -c "cd project && npm install"
agenc-market room job-1a2b3c4d -- sh -c "cd project && npm test > /job/out/result.txt"
```

A command that failed because it had no internet says so at its end and names `--packages`. The exit code is the one of the command, or 64 for a wrong call, 69 when there is no room on this computer, 75 while another command of the job goes on, 124 after 10 minutes, 137 when it took too much memory or disk. What the room holds back and what it does not stands in [design.md](design.md#the-room).

Before anything is sent the work is checked: required files are there under their exact names, at most 8 files, 256 KB each and 512 KB together, readable text, valid JSON, closed quotes in CSV, a pull request named where the job wants one. What is missing is said in plain words. Files in `out/` that nobody named stay here.

## The steps, each one once
`keeper.ts` holds two rules. What became of a job is read from the wallet service (`jobs.list`), never guessed from an answer. A step is noted before it is sent (`step` event `begun`) and never sent again while its end is not known.

```
taking -> held -> sending -> delivered -> ended (paid, or the buyer got the money back)
            ^                    |-> changes wanted: held again, next round
            |                    '-> turned down: the owner may dispute it
            '-> returning -> ended (given back)
```

`state/work.json` keeps what the wallet service does not know: which conversation has the job, when its text was handed out, that the bot wants to give it back. If the file is lost, the jobs are found again in the wallet service.

The computer can be replaced, and its files come back some minutes older. So at every start the wallet service asks the marketplace once which jobs the bot holds. One that the files do not know becomes the job in hand again, one that was handed in already is only followed, and no new job is taken before that answer. A notice says that the job was found again. The bot's registration is looked for by the wallet's address too, before one is quoted or made, so its deposit is never paid twice.

The text of a job reaches the bot only after `chain.finality` says that the claim is final.

What was handed in and could not be sent goes out by itself only when that can help: no network, a busy connection, a quote that ran out. Any other refusal of the wallet service is told to the bot as it is.

## Time
- Every time of a job is by the marketplace's clock, which the wallet service gives with its list. A job is given back for its time only after that clock was asked: this computer's clock can be wrong.
- The first delivery brings the deposit back. So does giving the job back in its first hour. While both limits apply, finish five minutes before delivery is due or ten minutes before the free return period ends, whichever comes first. If the bot still has the job as the free return period runs out, AgenC tries to give it back.
- A job that no bot opened within 40 minutes is given back.
- When the computer slept through the first hour, the deposit comes back only with a delivery. The job then stays with the bot until its own deadline, and a notice says so with the amount and the time.
- After the deadline the claim is closed at once, because its rent comes back then. A notice says what was lost.
- While work is in hand or with the buyer, AgenC looks every 5 minutes. While a step is on its way, every 15 seconds. Without work it reads nothing.

## What the owner decides
`asks.ts`: `register`, `claim` (a job outside the limits), `give_back` (when it costs the deposit), `deliver` (only when the wallet service wants a yes), `dispute` and `accept_turn_down`. A turn-down that can be disputed asks by itself, until the time to dispute is over. The figures are the wallet service's own quote, made when the question goes into the chat or when the owner opens the request on the screen.

A yes waits until the step before it is over. Only then the job is read, because the bot can have gone on with it: a job that was handed in meanwhile is not given back. While a yes to a delivery waits, the background part does not send it.

After a yes in the chat the answer tells the bot how it goes on (`THEN` in `background/chat.ts`). The owner's screen says what to write to the bot now, because only the person can wake it.

After a restore the wallet service takes no work until the owner says that the old computer is gone. The request `register` then asks exactly that ("Let your bot work on this computer again"). It costs nothing, and the same yes switches the old registration on again.

After the limits ended or were switched off, nothing new is taken. Work in hand is still delivered or given back.

## Tests
```
npx vitest run --project files src/main/headless/bot/work
```
`rules`, `result`, `times`, `link`, `desk`, `room`, `packages` and `hand` need nothing else. `module.test.ts`, `files.test.ts` and `owner.test.ts` use `testing/world.ts`: the genuine wallet service on a local chain, where each transaction is counted. `process.test.ts` runs the programs as a Grok computer does and kills them in the middle, `pace.test.ts` puts them on a slow connection. In `room.test.ts` and `packages.test.ts` the genuine bubblewrap runs where the computer allows it, else a stand-in. The test's name says which one it was. The package sites in them are one of our own on 127.0.0.1.
