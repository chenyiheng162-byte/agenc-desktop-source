/** Which files the chat may show and save (src/main/mediaFiles.ts), on real folders and links. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MediaFiles } from "../src/main/mediaFiles.js";
import type { TranscriptSnapshot, UiTurnEvent } from "../src/shared/types.js";

let root: string;
let files: MediaFiles;
const at = (...names: string[]): string => join(root, ...names);
const file = (...names: string[]): string => { mkdirSync(join(at(...names), ".."), { recursive: true }); writeFileSync(at(...names), "x"); return at(...names); };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-media-files-")));
  files = new MediaFiles(40);
  for (const folder of ["attachments", "recordings"]) files.addAppFolder(at("app", folder));
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe("the files a chat may show", () => {
  it("are those in the app's own media folders and in a chat's folder", async () => {
    const pasted = file("app", "attachments", "pasted-1.png"), note = file("app", "recordings", "voice-1.webm");
    const clip = file("project", "out", "clip one.mp4"), elsewhere = file("pictures", "private.png"), key = file("app", "wallet.png");
    expect(await files.find(pasted)).toBe(pasted);
    expect(await files.find(note)).toBe(note);
    expect(await files.find(clip)).toBeNull();
    files.addChats([{ cwd: at("project") }, {}, { cwd: "" }]);
    expect(await files.find(clip)).toBe(clip);
    expect(await files.find(elsewhere)).toBeNull();
    expect(await files.find(key)).toBeNull();
    // A folder whose name only starts the same is another folder.
    expect(await files.find(file("project-two", "a.png"))).toBeNull();
  });

  it("are looked at by what they really are, not by the name of a link", async () => {
    const secret = file("pictures", "private.mp4"), text = file("project", "notes.txt");
    files.addChats([{ cwd: at("project") }]);
    symlinkSync(secret, at("project", "clip.mp4"));
    symlinkSync(at("pictures"), at("project", "assets"));
    symlinkSync(text, at("project", "notes.png"));
    symlinkSync(file("project", "real.png"), at("project", "shown.png"));
    mkdirSync(at("project", "folder.png"));
    for (const name of ["clip.mp4", "assets/private.mp4", "notes.png", "folder.png", "missing.png", "notes.txt"]) expect(await files.find(at("project", name)), name).toBeNull();
    expect(await files.find(at("project", "shown.png"))).toBe(at("project", "real.png"));
    for (const odd of [`${at("project", "real.png")}\0.png`, "", undefined, 4, null]) expect(await files.find(odd)).toBeNull();
  });

  it("include a chat's files by the folder's real place once the window opened that chat", async () => {
    const made = file("disk", "project", "a.png");
    symlinkSync(at("disk", "project"), at("project"));
    files.addChats([{ cwd: at("project") }]);
    expect(await files.find(at("project", "a.png"))).toBe(made);
    expect(await files.find(made)).toBeNull();
    // Opening a folder that is no chat's opens nothing.
    files.openChat(at("disk"));
    expect(await files.find(made)).toBeNull();
    files.openChat(at("project"));
    expect(await files.find(made)).toBe(made);
  });

  it("include what the person attached or named, wherever it lies, and nothing an answer names", async () => {
    const [attached, named, spaced, tool, answered, earlier, sent] = ["attached.png", "named.jpg", "my trip.png", "tool.webp", "answered.png", "earlier.gif", "sent.mp3"].map((name) => file("pictures", name)) as [string, string, string, string, string, string, string];
    files.addFile(attached);
    files.addTranscript({ entries: [{ id: "1", role: "user", text: `Look at ${named}, please\n\n![attachment](${spaced})` }, { id: "2", role: "assistant", text: `See ${answered}` }],
      earlierTurns: { epoch: "e", items: [{ kind: "user", text: `and "${earlier}"` }, { kind: "assistant", text: answered }, 7] } } as unknown as TranscriptSnapshot);
    files.addTurnEvent({ type: "user_message_committed", text: sent } as UiTurnEvent);
    files.addTurnEvent({ type: "tool_call", requestId: "r", toolName: "ImagineImage", input: { prompt: "a cat", image: tool } } as UiTurnEvent);
    files.addTurnEvent({ type: "tool_call", requestId: "r", toolName: "FileRead", input: { file_path: answered } } as UiTurnEvent);
    files.addTurnEvent({ type: "message_committed", text: answered } as UiTurnEvent);
    for (const path of [attached, named, spaced, earlier, sent, tool]) expect(await files.find(path), path).toBe(path);
    expect(await files.find(answered)).toBeNull();
    // What the person attached is theirs to show, whatever a link's real name is.
    symlinkSync(file("pictures", "raw-0001"), at("pictures", "latest.png"));
    expect(await files.find(at("pictures", "latest.png"))).toBeNull();
    files.addFile(at("pictures", "raw-0001"));
    expect(await files.find(at("pictures", "latest.png"))).toBe(at("pictures", "raw-0001"));
    // A part of a named path is not named itself.
    files.addMessage(`${at("other")}${at("pictures", "answered.png")}`);
    expect(await files.find(answered)).toBeNull();
    files.addTranscript(null);
    files.addMessage(undefined);
  });

  it("wait for a message that is still on its way, and are refused at once after that", async () => {
    files = new MediaFiles(5_000);
    const named = file("pictures", "named.png"), other = file("pictures", "other.png");
    const asked = files.find(named);
    setTimeout(() => files.addMessage(`see ${named}`), 20);
    expect(await asked).toBe(named);
    // A file that is not there is answered without a wait: a picture being made is asked for again.
    const start = Date.now();
    expect(await files.find(at("pictures", "soon.png"))).toBeNull();
    expect(Date.now() - start).toBeLessThan(1_000);
    files = new MediaFiles(60);
    expect(await files.find(other)).toBeNull();
    const again = performance.now();
    expect(await files.find(other)).toBeNull();
    expect(performance.now() - again).toBeLessThan(50);
    files.addFile(other);
    expect(await files.find(other)).toBe(other);
  });
});
