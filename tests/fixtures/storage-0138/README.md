Five profiles of a Mac, written by the code of AgenC 0.1.38 itself (61f62fcd) through `tests/helpers/mac-app.ts`, with the
stand-in for Electron's storage of `tests/helpers/mac-storage.ts`. Every secret in them is invented. `keychain.json` holds the
passwords of the stand-in's keychain entries. Only `.paid-agent-salt` was there before 0.1.38 started, as plain text, so
that the files pass through a patch unharmed. `tests/earlier-key.test.ts` opens a copy of each with the code of today.

| Folder | What the person did on 0.1.38 | What 0.1.38 then did |
|---|---|---|
| `claude` | Market on, a provider key saved, Claude Code chosen, app started again | lost the choice, did not open the wallet |
| `dsh` | the same with dsh, then removed and added the provider key again (issue 56) | does not open the wallet in any start |
| `saved` | dsh chosen, app started again, then a provider key, an own connection and a Grok key saved | sealed them with the other key |
| `wallet` | Claude Code chosen, app started again, Market switched on | does not open the wallet from the third start on |
| `wallet-open-today` | the same, with Claude Code chosen again in the second start | opens the wallet, with the other key, in every start |
