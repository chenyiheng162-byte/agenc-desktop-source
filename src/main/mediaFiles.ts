import { realpath, stat } from "node:fs/promises";
import { sep } from "node:path";
import type { SessionInfo, TranscriptSnapshot, UiTurnEvent } from "../shared/types.js";
import { hasMediaName } from "./mediaProtocol.js";

/** How long a file waits to become known: the window draws the first message of a new chat while that chat is still being made. */
const WAIT_MS = 60_000;
/** The newest lines of the person's messages that name a media file. */
const MAX_LINES = 20_000;
/** The tools whose picture is for the reader (Transcript.tsx): what their call names is shown. */
const PICTURE_TOOL = /^(?:imagineimage|imaginevideo)$/i;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const inside = (path: string, folder: string): boolean => path.startsWith(folder.endsWith(sep) ? folder : folder + sep);

/** The path stands in the line by itself, not as a part of a longer one. */
function names(line: string, path: string): boolean {
  for (let at = line.indexOf(path); at !== -1; at = line.indexOf(path, at + 1)) {
    if (!/[\w.]/.test(line[at - 1] ?? "") && !/\w/.test(line[at + path.length] ?? "")) return true;
  }
  return false;
}

/**
 * The pictures, voice notes and videos the chat may show and save: what really lies in a chat's folder or in one of the app's own
 * media folders, and what the person attached or named in a message. Nothing else on the computer, whatever address is asked for.
 */
export class MediaFiles {
  readonly #appFolders: string[] = [];
  /** The folders chats work in, as they are named. True: the chat was opened in this run. */
  readonly #chatFolders = new Map<string, boolean>();
  readonly #files = new Set<string>();
  readonly #lines = new Set<string>();
  /** Asked for and not known, since something was last learned. */
  readonly #refused = new Set<string>();
  readonly #waiting = new Set<() => void>();

  constructor(private readonly waitMs = WAIT_MS) {}

  /** A folder of the app's own that holds media: attachments, voice notes, pictures a tool returned. */
  addAppFolder(folder: string): void { this.#appFolders.push(folder); }

  /** The folders the listed chats work in. */
  addChats(sessions: readonly Pick<SessionInfo, "cwd">[]): void {
    for (const { cwd } of sessions) if (cwd && !this.#chatFolders.has(cwd)) { this.#chatFolders.set(cwd, false); this.#learned(); }
  }

  /** The window opened a chat that works here, so files may come by the folder's real place too. A folder of no chat is none. */
  openChat(cwd: unknown): void {
    if (typeof cwd === "string" && this.#chatFolders.get(cwd) === false) { this.#chatFolders.set(cwd, true); this.#learned(); }
  }

  /** A file the person attached, by its real path. */
  addFile(path: string): void {
    if (!this.#files.has(path)) { this.#files.add(path); this.#learned(); }
  }

  /** A message of the person's: the files it names are shown with it. */
  addMessage(text: unknown): void {
    if (typeof text !== "string") return;
    for (const line of text.split("\n")) if (hasMediaName(line, true) && !this.#lines.has(line)) { this.#lines.add(line); this.#learned(); }
    for (const oldest of this.#lines) {
      if (this.#lines.size <= MAX_LINES) break;
      this.#lines.delete(oldest);
    }
  }

  /** A conversation on its way to the window. */
  addTranscript(snapshot: Pick<TranscriptSnapshot, "entries" | "earlierTurns"> | null | undefined): void {
    for (const entry of snapshot?.entries ?? []) if (entry.role === "user") this.addMessage(entry.text);
    for (const item of snapshot?.earlierTurns?.items ?? []) if (isRecord(item) && item.kind === "user") this.addMessage(item.text);
  }

  addTurnEvent(event: UiTurnEvent): void {
    if (event.type === "user_message_committed") this.addMessage(event.text);
    else if (event.type === "tool_call" && PICTURE_TOOL.test(event.toolName)) this.addMessage(JSON.stringify(event.input));
  }

  /** The real path of a media file that may be shown, or null. */
  async find(path: unknown, waitMs = this.waitMs): Promise<string | null> {
    if (typeof path !== "string" || path.includes("\0") || !hasMediaName(path)) return null;
    let file: string;
    try {
      file = await realpath(path);
      if (!(await stat(file)).isFile()) return null;
    } catch { return null; }
    if (this.#files.has(file)) return file;
    // The name a link gives a file says nothing about the file.
    if (!hasMediaName(file)) return null;
    const until = Date.now() + waitMs;
    for (;;) {
      if (await this.#belongs(path, file)) return file;
      if (this.#refused.has(path)) return null;
      if (!await this.#more(until - Date.now())) { this.#refused.add(path); return null; }
    }
  }

  async #belongs(path: string, file: string): Promise<boolean> {
    if (this.#files.has(file)) return true;
    // Only folders that can hold the file are looked at: another chat's may lie on a disk that does not answer.
    const folders = [...this.#appFolders, ...[...this.#chatFolders].flatMap(([folder, opened]) =>
      opened || inside(path, folder) || inside(file, folder) ? [folder] : [])];
    for (const folder of folders) {
      const place = await realpath(folder).catch(() => null);
      if (place !== null && inside(file, place)) return true;
    }
    for (const line of this.#lines) if (names(line, path)) return true;
    return false;
  }

  #learned(): void {
    this.#refused.clear();
    for (const wake of [...this.#waiting]) wake();
  }

  /** True once something new is known, false when the time is over. */
  #more(ms: number): Promise<boolean> {
    if (ms <= 0) return Promise.resolve(false);
    return new Promise(resolve => {
      const done = (more: boolean): void => { clearTimeout(timer); this.#waiting.delete(wake); resolve(more); };
      const wake = (): void => done(true);
      const timer = setTimeout(done, ms, false);
      this.#waiting.add(wake);
    });
  }
}

/** The app's own: what the ipc handlers learn here, the media scheme and the save buttons ask. */
export const mediaFiles = new MediaFiles();
