/**
 * Where a user tab's downloads and the pane's pictures are saved: `.agenc/downloads` in the open chat's project, or a
 * private folder of this run while no chat has one. The page names the file and the project may bring the folder, so
 * nothing on the way is followed when it is a link: what is saved here stays here.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

function isLink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
}

export class BrowserDownloads {
  #project: string | null = null;
  #own: string | null = null;

  /** The open chat's project, or null. */
  get project(): string | null { return this.#project; }

  use(cwd: string): void {
    if (cwd.startsWith("/")) this.#project = cwd;
  }

  /** The folder, made when it is missing. */
  folder(): string {
    if (this.#project === null) {
      if (this.#own === null || !existsSync(this.#own)) this.#own = mkdtempSync(join(tmpdir(), "agenc-browser-downloads-"));
      return this.#own;
    }
    let at = this.#project;
    for (const name of [".agenc", "downloads"]) {
      at = join(at, name);
      mkdirSync(at, { recursive: true });
      if (isLink(at)) throw new Error("This project's .agenc/downloads is a link to another folder, so nothing is saved there.");
    }
    return at;
  }

  /** Where a file with this name goes, or null when it cannot be saved. */
  pathFor(name: string): string | null {
    try {
      const target = join(this.folder(), basename(name));
      // Chromium writes the second one first and gives it the name at the end.
      return isLink(target) || isLink(`${target}.crdownload`) ? null : target;
    } catch { return null; }
  }
}
