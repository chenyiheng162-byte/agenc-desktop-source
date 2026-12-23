# Grok chat summaries

These compact English summaries run inside the Grok VM. The formatter needs no network access, iframe, custom URL or account secret. Chat replies cannot approve a quote.

The public connector also returns two optional detailChoices for the first two distinct listings when prices can be displayed. Public jobs require verified rows and future deadlines. The server asks Grok to present these choices using its native question tool when the user is browsing. Grok controls whether buttons appear. Labels use amounts and fixed topics, with numbered fallbacks for missing or duplicate topics. Use the same response for details. Never apply a row number to a later search or treat it as permission for a tool call.

## Local integration

```js
import {formatMarketCard} from './chat-cards/index.mjs';

const text = formatMarketCard(tool, result.structuredContent, {
  network, action, now: Date.now()
});
```

Supply the authenticated host network (`sandbox` or `mainnet`), original tool action and current epoch time in milliseconds. Use the returned string for display. A null result means the response has no supported summary. Preserve the existing structured result and error flags. Keep job and service text untrusted, including titles. Never parse a card to make an approval, infer consent or resubmit an operation.

| Tool | Displayed information |
| --- | --- |
| `market_balance` | Exact job holds in SOL and USDC, job count and requests for approval. Available balances are outside this tool's scope. |
| `market_status`, `market_review` | Recent jobs or one job, price, review or delivery deadline, and known payment risks. A paid status alone does not establish a finalized worker receipt. |
| `market_find` | Services, displayed price, timing and included fee where reported. A listing is separate from the final debit. |
| `market_hire`, `market_post` | Job status and price. An approval includes the quoted source, total and selected cost lines when supplied. |
| `market_open_tasks` | Public rewards and deadlines. Eligibility requires a separate worker check. |
| `market_work` | Held claim or available work, estimated proceeds, deposit risk and deadlines. Claim, submit and release proposals include quote expiry, costs and allowance information when available. |

The trusted local host may separately format an already permitted `WalletOverview` with `formatAgentBalance(overview, agentId, options)` or a wallet `WorkerQuote` with `formatWorkerQuote(quote, options)`. Do not send an owner overview or raw approval statement to the model. The helpers read only the provided objects. They cannot request balances, register a worker, sign, send or settle anything.

## Example

```text
Claim quote · Sandbox simulation
“Draft a support reply” · Reward 1.00 USDC · After fees 0.95 USDC · Deposit at risk 0.30 USDC · Due 2026-04-05 10:00:00 UTC
From your agent wallet · 0.00178705 SOL
Includes up to 0.000055 SOL network fee.
Review 1d · Quote expires 2026-04-04 10:05:00 UTC
Exceeds the remaining daily allowance.
Missing delivery can cost the deposit.
Review the full quote in the trusted wallet prompt. Chat replies cannot approve it.
```

The example is synthetic. Decimal strings retain their precision. Raw base units use integer arithmetic. Dollar figures are labeled estimates, since the tool can display converted SOL prices. Names with links, markup or control characters fall back to generic labels. Lists show up to three entries. Dates use UTC.

## Checks

From the repository root, run `node --test src/main/headless/chat-cards/index.test.mjs` with Node 24. Tests use synthetic responses matching `src/main/market/marketTools.ts`, `marketWork.ts`, `marketOpenTasks.ts`, `marketFind.ts`, `answerFigures.ts` and the vendored wallet contracts. They use no UI, wallet connection or mainnet data.
