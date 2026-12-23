/** What the archive runs as `agenc-market`: the main network, with the wallet service beside this file. */
import { packagedService } from "./background/service.js";
import { runCommand } from "./cli.js";
import type { Feed } from "./package/release.js";

// Set by scripts/build-bot-market.mjs for a release, null in a private version. A checkout has none.
declare const __AGENC_RELEASE_FEED__: Feed | null;

runCommand({ network: "mainnet", open: packagedService(), feed: typeof __AGENC_RELEASE_FEED__ === "undefined" ? null : __AGENC_RELEASE_FEED__ });
