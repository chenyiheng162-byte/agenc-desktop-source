/** Where AgenC for Grok Bot is kept on the bot's computer. */
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export interface Places {
  readonly home: string;
  /** One folder per unpacked version, and the links below. */
  readonly programs: string;
  /** Points at the version in use. Replacing this link is the whole switch. */
  readonly current: string;
  /** Points at the version before it, kept for going back. */
  readonly previous: string;
  /** The Node.js the installer ran with. A connector can start with an empty PATH. */
  readonly node: string;
  /** What Grok's connector and the terminal start. It stays the same in every version. */
  readonly command: string;
  /** The wallet, the limits, the jobs and the records. Nothing here ever deletes it. */
  readonly state: string;
}

/**
 * Fixed places below the home folder, without XDG variables: the installer, Grok's connector and the
 * terminal on the phone start with different environments and must all find the same copy.
 */
export function placesIn(home: string = homedir(), state = process.env.AGENC_MARKET_HOME): Places {
  if (!isAbsolute(home)) throw new Error("The home folder of this computer is unknown. Set HOME and try again.");
  const programs = join(home, ".local", "share", "agenc-market");
  return {
    home,
    programs,
    current: join(programs, "current"),
    previous: join(programs, "previous"),
    node: join(programs, "node"),
    command: join(home, ".local", "bin", "agenc-market"),
    state: state !== undefined && isAbsolute(state) ? state : join(home, ".agenc-market"),
  };
}
