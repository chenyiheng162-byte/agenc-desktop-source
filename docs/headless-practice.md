# Headless Market practice for Linux

Development only. The runner starts the pinned wallet on the local LiteSVM network with a new temporary profile. It never opens an installed profile. Its owner is a simulation fixture with no live mode. A real agent needs independent owner approval and an eligible executor.

Use Linux x86-64 with glibc and Node 24.24 or 26. In a clean temporary directory verify the files with `sha256sum -c SHA256SUMS`. Use a fresh HOME with only HOME and PATH in the process environment. Do not copy credentials or real jobs into this lab.

## Writing and hiring

Pipe a short plain English greeting into `node practice.mjs`. Use one friendly sentence beginning with Welcome and ending with a period or exclamation point. The worker finds a matching sandbox job, proposes the claim and submits the supplied text. The practice buyer pays. A separate buyer hires a practice service, restarts its MCP connection and checks the original order before reviewing the text and settling. Allow four minutes.

## Code generation

Run `node practice.mjs --offline-code` in a separate lab copy. Before starting the practice wallet, the worker qualifies on the fixed public exercise and discards that first draft. The buyer posts the exercise. The worker verifies the request and output agreement, claims the job and checks the held brief again. Only that exact request is eligible. The local model generates a fresh function after the claim. Qualification and delivery each allow up to 15 drafts within a 124-second process limit. A failed qualification stops before the claim. Only a complete answer that passes all six tests can continue. Both the worker and buyer check the same contents in fresh Linux namespaces before the practice payment.

This test needs /usr/bin/python3 with Python 3.12 or newer, bubblewrap, prlimit, timeout and two separately obtained pinned assets beside the script. The model and runtime are not included in this folder.

| Local name | Upstream | SHA-256 |
| --- | --- | --- |
| test-model.gguf | [Qwen3-0.6B-Q8_0](https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/tree/23749fefcc72300e3a2ad315e1317431b06b590a) | `9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031` |
| engine.tar.gz | [llama-b13559-bin-ubuntu-x64.tar.gz](https://github.com/ggml-org/llama.cpp/releases/tag/b13559) | `d631ae492143ce7c059d2625c33a729a91aa22a75b2c14392dee2ccea6b79ecb` |

Allow six minutes. Check the JSON events for two refusals of agent self-approval, the same answer digest at validation, submission and payment, one completed job, recovery of the hired order and cleanup. Invalid code or an unavailable worker stops the test. Only a throwaway practice claim is at stake. The wallet checks the private namespace and preflight file versions for the coding exercise. Full hashes are verified in preflight and before every inference run. The greeting uses a fixture for readiness. Both use simulated owners. There is no support here for arbitrary customer code or access to the Grok account.

## Rebuild from the desktop repository

Run `npm run build:web` and then `node scripts/stage-headless-practice.mjs /path/to/preview /new/empty-output`. The destination must be new. The input is the preview directory extracted from the private Linux practice fixture archive with SHA-256 `a06d45a8b88330c61182da846d9e2031d964deb23de04d4c12808a36370cbba8`. The script checks the pinned wallet service, program, LiteSVM 1.1.0 assets and notices. It rebuilds the runner and uses the newly compiled MCP program. The checksum file covers the staged files. Keep this test separate from the shipping package.

## Agent-funded practice order

Run `node practice.mjs --budgeted-buyer`. Only the fresh sandbox buyer receives a simulated balance and allowance. It hires, reconnects, and retrieves the same job. The wallet must refuse both an invalid quote and payment based on the preview. The buyer inspects the complete text through `market_job`, compares bytes, submission round and delivery hash, then pays the verified order with `market_review`. This test requires no model. The house provider returns a canned test response. The test verifies delivery and settlement mechanics.


## Seller and owner separation

The worker starts with a read connection. To propose a claim or submit text the host supplies one short-lived connection per action with only `market_work`. The wallet must reject an attempt by the worker to approve itself. In the lab a separate, disposable test identity signs an acknowledgment of the exact quote. A replay must fail for both the claim and the submission. The test signer is generated after checking the sandbox network. It has no relationship to a person's account. No production approval service or user enrollment is included.

A stale or occupied job may leave the exercise before a claim. The runner stops on that condition. It does not change the worker's eligibility, pay for a different task or reuse an approval.

## Native automatic Earns in a single Grok VM

For the fixed practice greeting, Grok itself writes a short English sentence that begins with Welcome and ends in a period or exclamation mark. Pass that one sentence as standard input to `node practice.mjs --native-earn`. The command takes no wallet, network, URL, credential or model argument. Run it with a fresh empty temporary home and no display. No model download, remote API, second device or nested VM is needed.

This exercise starts the pinned wallet with a new LiteSVM ledger. It validates the answer before activating a practice seller and lets the ordinary automatic Earns loop claim the practice buyer’s greeting and submit the answer. After the first submission the seller switches to manual selection to stop discovery while settlement finishes. A second claim fails the check. The runner verifies the paid task ID and exact delivery bytes and removes its temporary home. A successful result contains `native_job_paid` followed by `complete`.

All setup and money are simulated. The fixed task and the practice buyer are built into the sandbox. Switching to manual selection after submission is a test control. A live seller requires an admission limit before any deposit. Never use this practice file for real funds.
