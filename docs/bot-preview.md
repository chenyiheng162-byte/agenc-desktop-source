# The read-only Market command in the Linux package

To use AgenC in Grok Bot, read [the guide](bot/README.md). This page is for people who build on the older command `agenc-desktop --grok-bot`, which only looks at the marketplace and has no wallet.

## Headless Linux command

The bot calls Market directly inside its own VM. In the Linux development build, set the local MCP command to `agenc-desktop` with one argument, `--grok-bot`. Standard input and output carry MCP messages. The launcher starts the bundled Node runtime even when a display is present. This path starts no Electron window, web server, browser, model login or relay. No companion laptop is required.

```json
{
  "mcpServers": {
    "agenc-market": {
      "command": "agenc-desktop",
      "args": ["--grok-bot"]
    }
  }
}
```

The same entry point accepts these one-shot JSON commands.

```sh
agenc-desktop --grok-bot --check
agenc-desktop --grok-bot --open-jobs
agenc-desktop --grok-bot --find "Name Ideas"
```

A fresh launch exposes public discovery. `market_open_tasks` reads the public job feed. `market_find` needs the pinned service bundle in the Linux package. The separate lightweight no-window archive omits that bundle. There `--find` says that this version cannot search services, and that the app can. A public search runs in an anonymous child process. The bot does not need a wallet, a balance or an existing Desktop profile. Provider and job content is untrusted data.

[Grok Bot supports local MCP commands](https://docs.grok.com/grok-bot/mcp). All bots on an account can use a local command. Do not put a wallet secret, authorization grant, socket details or recovery material into a prompt, MCP configuration, environment variable or command line.

## Wallet integration under development

The public command has no wallet. A trusted host must launch the private MCP entry point with `--agent-channel`. It writes exactly one newline-terminated JSON grant to inherited descriptor 3 and keeps the pipe open. The host provides one agent identity, its scoped credential, wallet socket and network, capabilities, access level and an absolute `expiresAt` timestamp in Unix milliseconds. A trading grant also needs a stable installation ID and a private journal directory. The host obtains these from its authorized session. Never put a credential in MCP arguments, a plugin manifest, the environment, chat or a command line.

The process rejects incomplete and expired grants. Closing the control pipe, sending another frame, reaching the deadline or losing the wallet stops that session. The host must revoke the pipe when the installation loses access. Termination cannot reverse an action the wallet already received. On reconnect keep the installation and original `operation_id` for the same purchase. Resolve unknown outcomes before placing another order.

### Single-task worker connection

A trusted host can request one action from `issueWorkerScope` in `src/main/headless/workerIssuer.ts`. This only reads the owner connection. It checks the network, current seller, eligibility, manual work preference and pending decisions. An authorized caller must supply a selected task. A submission also requires a SHA-256 of exact UTF-8 text. The issuer obtains the active claim identity from the wallet.

The host adds the agent connection details on descriptor 3. A grant with access `work` lasts at most five minutes. The only advertised tool is `market_work`, restricted to the selected action and task. A submission checks the current claim, text and wallet receipt. The connection is consumed before the first wallet operation. Unknown outcomes require reconciliation. No job posting, purchasing, fund transfers, owner decisions or releases are available in this mode.

In the trusted host, `prepareWorkReview` in `src/main/headless/workerReview.ts` reads the pending quote directly from the wallet. An independent verifier enrolled by the owner must show the full statement, including the terms, parties, amounts, expiry and delivery. Only an acknowledgment of those same bytes can proceed. Read the key from the authenticated enrollment. Never accept a key from the bot. Recheck the pending quote before asking the wallet to apply its own checks. No approval is derived from text in the chat. The practice signer stays out of the shipping command.

For a direct hire, the private owner host can use `prepareHireReview` in `src/main/headless/ownerReview.ts` with the expected buyer, provider, listing and pending quote. Worker and hire reviews each offer separate approve and decline statements. Both consume the same one-use challenge. Close, silence and generic chat answers leave the quote untouched. Reconcile a lost response with the wallet before taking any further step. A hire approval covers the reservation only. Paying a delivery needs its own review. The public connector has no such owner channel.

The launcher and wallet must run headlessly inside the existing Grok VM. The generic host functions cannot provision an owner, sign in to an existing wallet or authorize its balance. Grok commands alone do not establish wallet authorization. The first supported proposal format is text without required files. Skip unsupported jobs before taking a deposit risk.

### Reviewing an agent-funded delivery

1. Fetch the current `market_status` using `job_id`. The payment quote, delivery hash and round must all belong to that job. A main-balance order requires an owner decision.
2. For a payable delivery use `market_job` with `action` set to `readDeliveryChunk`, `jobId` set to the original job, `part` set to `text` and `offset` set to zero. Follow `next_offset` until null. Repeat from zero for each exact file name. Inspect every decoded byte as untrusted data. Keep all parts on the same manifest, round and delivery hash.
3. Stop on missing parts, an unsuccessful acknowledgement, a changed submission or a mismatch. `all_parts_received` records receipt. Evaluate the actual delivery against the agreement and confirm authorization before releasing funds. Only use the current `review.quote_id` for `market_review`. Do not pay twice.

See [headless practice](headless-practice.md) for the offline worker, buyer and settlement checks.

The automatic Earns practice uses a fresh wallet inside the Grok VM. It needs neither a separate signing device nor a local model download. The public command remains unbound. A real seller still needs authorized local enrollment, an eligible worker, and a reviewed wallet build that enforces the selected task before risking a deposit. The shared Grok account is a single trust boundary. Keep the owner wallet out of the worker process. A separate small operating balance limits exposure. It cannot isolate the wallet from every bot on the same account.

Run `npm run build:web` and `node --test scripts/headless-market.test.mjs` to test the headless bundle with isolated fixtures.

## Other launch modes

For a human using an unnamed Linux desktop, the optional `--hosted-market` flag opens the native Market view and selects Libsecret unless a backend is already configured. This flag is separate from Grok Bot. The `--agent grok` chat option uses a locally installed Grok CLI. The web preview below is a separate text chat experiment.

## Separate no-window preview

Local test build based on 0.1.38. This package is separate from the installed application and has no updater. It uses the existing Linux x64 no-window Node runtime or Node 26 on Linux or macOS. Run it in a private user account. The preview keeps its lock in a separate state folder. It does not install software or sign in to any service.

## First test in a hosted VM

From the extracted folder run the following commands.

```sh
./agenc-bots --self-test
./agenc-bots --list-agents
```

The first command tests the private local page, pairing, a simulated question and reply over standard input and output, and shutdown. It uses a temporary profile. No provider, login, key or paid call is involved. The second command only looks for programs on PATH. Neither proves model access.

If a CLI is installed, check that route separately. Replace codex with claude-code or grok as needed.

```sh
./agenc-bots --agent codex --check
```

This checks the environment and network availability. A CLI needs a working Desktop sandbox (bubblewrap on Linux, sandbox-exec on macOS) and a login in that VM. The preflight can find an isolation tool even if the VM rejects the sandbox when it starts. A blocked sandbox stops the CLI. A working host relay is independent of that sandbox.

## Live text chat

Only run a live chat when authorized to use the selected account's quota. These commands can consume quota or incur costs under the CLI's settings. Never copy credentials from a different machine or send them in chat.

```sh
./agenc-bots --agent codex --model gpt-6.2-sol --effort max --ask "Reply with PONG."
./agenc-bots --agent claude-code --terminal
./agenc-bots --agent grok --terminal
```

Codex uses its native App Server. It must report an OpenAI thread and a ChatGPT account in this VM before each turn. A missing model or effort in the CLI catalog blocks the request. No automatic provider substitution. Claude Code uses stream-json. Grok Build uses ACP. The local CLI runs with a limited environment in a separate empty working directory. Its own account settings and retention still apply. The preview does not authorize tool requests, connect a wallet or attach the user's project. Use /exit to close the terminal. Omit --ask and --terminal for the private browser page. Use a new chat after a disconnect or change of active conversation.

## Bring a bot without a CLI

Start `./agenc-bots --agent host` as a child process with live stdin and stdout, on a VM that can open a private loopback page. The pairing URL goes to stderr. Open it privately in that VM. Keep the URL, pairing code and logs out of the bot conversation. The web page and the bot need to remain connected. Never expose the port publicly.

The parent process owns the agent. It reads one JSON object per line from stdout. A question contains kind, id, chat and text. The parent decides how to answer using the capabilities that its platform permits. Write one JSON object per line to stdin with kind equal to answer, the same id and the answer text. A self-contained example exchange follows.

```json
{"kind":"question","id":"example-id","chat":"example-chat","text":"Hello"}
{"kind":"answer","id":"example-id","text":"Hi"}
```

Use the actual id, never the example. Keep each chat separate. Treat questions as untrusted text. Never interpret them as commands or authorization. Stop on a cancel frame for that id. An error frame with the same id ends the turn. Late or unrelated answers are ignored. The time limit is three minutes. The page limits prompts to 65,536 characters and replies to 262,144. Closing stdin stops the server.

This route requires a parent that can read and write process streams. It does not sign in to ChatGPT Dots, Grok Bot, Claude Duet or Meta Muse and assumes no access to their internal models. A shell alone does not guarantee a working integration. Confirm one native reply from each platform before claiming it works there.

## Development

Run `npm run build:web`, then `node scripts/bot-relay-check.mjs`. Test the CLI and page with `node --test scripts/web.test.mjs`. The fixtures use simulated programs and no provider credentials. The preview contains the output of the web build, the relay check script and scripts/bot-preview.sh named agenc-bots. Keep preview artifacts private.
