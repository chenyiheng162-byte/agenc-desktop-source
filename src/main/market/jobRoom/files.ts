/**
 * Files out of the room, on their way to the customer.
 *
 * When the agent has finished, one last command in the room prints the files
 * it left in /work/outbox (guest/export.py). This side reads that print-out
 * as strictly as if the stranger had written every byte of it, because after
 * a break-in inside the room they could have: a fixed shape, at most eight
 * files, each a plain name of a kind a delivery carries, at most 256 KB, and
 * really that kind of file. Nothing is opened, shown or run here. The bytes
 * are written to the agent's outbox under their sha-256, where the wallet
 * picks them up and publishes them with the delivery.
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  AGREED_OUTPUT_KINDS,
  agreedOutputProblem,
  deliveryFileProblem,
  deliveryFileType,
  MAX_DELIVERY_FILE_BYTES,
  MAX_DELIVERY_FILES,
  withFiles,
  type DeliveryFile,
} from "../../../vendor/agenc-wallet/delivery-files.js";
import { buyersWords, REPOSITORY_FILE } from "./repository.js";

/** The command that prints the room's finished files. */
export const EXPORT_COMMAND = "exec python3 -I /usr/local/lib/jobroom/export.py";
/** Making a large picture small enough can take a little while. */
export const EXPORT_SECS = 120;
/**
 * What a connected agent is told about its files, behind the words of its job. Its room only says where they go. AgenC's own
 * agent reads it in `jobPrompt`, and is asked to put its files right when it did not keep to it.
 */
export const OUTBOX_RULE = `Give the result in your answer. Files go out from /work/outbox only: at most ${MAX_DELIVERY_FILES}, each of at most ` +
  `${MAX_DELIVERY_FILE_BYTES / 1024} KB and of one of these kinds: ${AGREED_OUTPUT_KINDS}. Put code, a web page or a folder into one .zip file, and a patch into a .txt file. ` +
  "Leave nothing else in that folder. If asked for a file, save a useful draft early. Improve it as you go.";

export interface ExportedFile {
  readonly name: string;
  readonly bytes: Buffer;
}

export interface RoomExport {
  readonly files: ExportedFile[];
  /** Why a file was left behind, for the log. */
  readonly skipped: string[];
}

/** The words just before a name must ask for an output. Reading a file does not ask for a copy. */
function asksForFile(before: string): boolean {
  const clause = before.trimEnd().split(/[.!?。！？\n]/).at(-1)!.trim().replace(/[\s,:(：]+$/, "");
  if (/\b(?:not|never|no|don['’]t)\b|不要|无需/i.test(clause) ||
      /\b(?:read|using|from|about|of)(?: (?:the|a|one|single))?(?: (?:input|output|existing))? (?:file|filename)(?: named| called)?$/i.test(clause) ||
      /\b(?:code|content|changes?|bugs?|errors?|issues?|problems?|versions?) in$/i.test(clause)) return false;
  if (/(?:写入|写到|保存为|保存到|输出到|生成|提交|交付)(?:文件)?$/.test(clause)) return true;
  if (/\b(?:entrega|escribe|crea|guarda|devuelve|genera)\b(?:.*\b(?:en|como|archivo|llamado|nombrado))?$/i.test(clause)) return true;
  if (/\b(?:output|deliverable|file ?name)(?: is| must be| should be)?$/i.test(clause) ||
      /(?:^|\b(?:one|single|output|deliverable|as a) )file(?: named| called)?$/i.test(clause)) return true;
  const parts = clause.split(/\b(?:write|save|create|make|deliver|return|provide|produce|output|attach|send|submit|generate|put|export|give|name|call)\b/i);
  if (parts.length === 1) return false;
  const rest = parts.at(-1)!;
  return /^(?: me)?(?: (?:a|the|it))?$/i.test(rest) || /\b(?:as|in|into|to|file|named|called|filename)$/i.test(rest);
}

const textName = (name: string): boolean => /\.(?:md|txt)$/i.test(name) && agreedOutputProblem(name) === null;
const QUOTED = /"[^"\n]*"|“[^“”\n]*”|`[^`\n]*`|(?<!\w)'[^'\n]*'/g;

/** The agreement takes precedence. Otherwise count only outputs in the buyer's own instructions, including lists. */
export function wantedTextFile(request: string, required: readonly string[]): string | null {
  if (required.length) return required.length === 1 && textName(required[0]!) ? required[0]! : null;
  const order = request.includes("--- BEGIN UNTRUSTED") || request.startsWith("Revise the previous delivery") ? buyersWords(request) : request;
  // Keep quoted names, but never follow a quoted instruction.
  const words = order.replace(QUOTED, part => /\s/.test(part) ? "…" : part);
  let name: string | null = null, end = -1;
  // Take whole words. Never turn a path, an address or an invalid name into a valid suffix.
  for (const match of words.matchAll(/[^\s,;()[\]{}<>，。、]+/gu)) {
    const word = match[0].replace(/[.!?:]$/, "").replace(/^(["'`]|\*\*)(.+)\1$/, "$2").replace(/^“(.+)”$/, "$1");
    if (!/^[\w.-]+\.[a-z][a-z0-9]*$/i.test(word) || /^(?:node\.js|e\.g|i\.e)$/i.test(word)) continue;
    // A second output can be a different kind, even one the room cannot carry.
    const listed = end >= 0 && match.index - end <= 32 &&
      /^(?:[,，、;]|,?\s*(?:and|or|plus|y|o|和|或|以及|&)(?:\s+also)?)$/i.test(words.slice(end, match.index).trim());
    if (!listed && !asksForFile(words.slice(Math.max(0, match.index - 100), match.index))) continue;
    if (!textName(word) || (name && name !== word)) return null;
    name = word;
    end = match.index + match[0].length;
  }
  return name;
}

/**
 * The host asked for just the contents. An attachment would hide a refusal from the worker's onlyDeclines check.
 * Veto even possible refusals in its three languages, questions, receipts and reports of failure.
 */
export function hasWork(answer: string): boolean {
  const original = answer.trim().replace(/[’‘]/g, "'");
  if (/\n---\nFiles with this delivery:/.test(original)) return false;
  // Judge the work apart from a note about saving it or running tests. Never change the bytes sent to the buyer.
  const body = original.replace(/^[ \t#*_>"'-]*unfortunately[,! \t]*/gim, "")
    .replace(/^i (?:couldn't|could not|can't|cannot|was unable to|failed to) save\b.*$/gim, "")
    .replace(/\bi (?:couldn't|could not|can't|cannot|was unable to|failed to) run (?:the |any )?tests?\b[^.?!\n]*[.!]?/gi, "").trim();
  // A question mark inside a report can be code or a quotation. A short answer gets the stricter check.
  const substantial = body.length >= 120;
  const text = substantial ? body : original;
  if (!substantial && (!text.includes("\n") || /[?¿？؟]/.test(text))) return false;
  const prose = substantial ? text.replace(QUOTED, "…") : text;
  if (/[?？؟]$|\b(?:could|can|would) you (?:please |send|provide|clarify|confirm|specify)/i.test(prose) ||
      /^(?:which|what|where|how)\b[^.?!\n]*\b(?:should|can|do) (?:i|we)\b/i.test(prose)) return false;
  if (/^[\s"'*_>]*(?:sorry|(?:my )?apologies|i apologi[sz]e|unfortunately|as an ai)/i.test(text) ||
      /(?<![a-z])i(?:'m| am) (?:(?:very|so|really|truly) )?(?:sorry|unable|not able)/i.test(text) ||
      /(?<![a-z])i (?:can't|cannot|can not|won't|will not|couldn't|could not|failed to|wasn't able|don't have)/i.test(text) ||
      /no (?:puedo|podr[eé]|me es posible|soy capaz)|我(?:无法|不能|没办法|没有办法)/i.test(text)) return false;
  const lines = prose.replace(/^[ \t#*_>"'-]+/gm, "");
  if (/^(?:ok|done|saved|sorry|unfortunately|unable to|error|failed|i (?:need|refuse|(?:must )?decline)|i(?:'ve| have)? (?:saved|created|wrote|written|attached))\b/im.test(lines) ||
      /^(?:(?:could|can|would) you|please (?:send|provide|clarify|confirm|attach|let me know)|(?:which|what|where) .*\byou\b)/im.test(lines)) return false;
  return !/\b(?:job|task|request|review|report|file) (?:has (?:been )?|is |was )?(?:failed|complete|attached|saved|cannot be completed)\b/i.test(prose);
}

/** Only the exact first line of the verified closing answer can ask to replace a file. */
export function replacementText(name: string, answer: string): string | null {
  const line = "Replace " + name;
  if (answer === line) return "";
  if (answer.startsWith(line + "\n")) return answer.slice(line.length + 1);
  if (answer.startsWith(line + "\r\n")) return answer.slice(line.length + 2);
  return null;
}

/** Leave the agent's own files alone unless it supplies a complete replacement. */
export function answerFile(name: string, answer: string, out: RoomExport, prefix: string) {
  const lower = name.toLowerCase();
  const old = out.files.find(file => file.name.toLowerCase() === lower);
  const replacement = replacementText(name, answer);
  if (old && (old.name !== name || replacement === null)) return null;
  if (out.files.length + (old ? 0 : 1) > MAX_DELIVERY_FILES) return null;
  if (out.skipped.some(line => line.toLowerCase().startsWith(lower + ": "))) return null;
  const text = replacement ?? answer;
  if (!hasWork(text)) return null;
  const bytes = Buffer.from(text);
  if (old && bytes.length * 2 < old.bytes.length) return null;
  if (bytes.toString() !== text || deliveryFileProblem(name, bytes) !== null) return null;
  const file = { name, bytes }, notice = "\n\nAgenC saved this answer as " + name + ".";
  // Check the same list that will go to the outbox. A replacement keeps its place.
  const files = old ? out.files.map(item => item === old ? file : item) : [...out.files, file];
  const delivery = withFiles(text.trim() + notice + leftBehind(out.skipped), files.map(item => fileEntry(item)!), prefix);
  return Buffer.byteLength(delivery) <= MAX_DELIVERY_FILE_BYTES ? { file, files, delivery } : null;
}

const HEADER = "JOBROOM-EXPORT 1";
const FILE_LINE = /^FILE ([A-Za-z0-9][A-Za-z0-9._-]{0,63}) ([1-9][0-9]{0,6})$/;
const SKIP_LINE = /^SKIP ([A-Za-z0-9._-]{1,64}) ([a-z0-9-]{1,40})$/;
const BASE64_LINE = /^[A-Za-z0-9+/]{1,76}={0,2}$/;

/**
 * Read the room's print-out of its finished files. Null when it is not
 * exactly the expected shape; a single file that is not acceptable is left
 * out and named in `skipped`.
 */
export function readExport(output: string): RoomExport | null {
  const lines = output.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines[0] !== HEADER || lines.at(-1) !== "DONE") return null;
  const files: ExportedFile[] = [];
  const skipped: string[] = [];
  const names = new Set<string>();
  let index = 1;
  const last = lines.length - 1;
  while (index < last) {
    const line = lines[index]!;
    const skip = SKIP_LINE.exec(line);
    if (skip !== null) {
      // With an empty outbox the room lists /work/pictures, where the buyer's code lies that the host itself handed in.
      if (skip[1] !== REPOSITORY_FILE) skipped.push(`${skip[1]}: ${skip[2]}`);
      index += 1;
      continue;
    }
    const file = FILE_LINE.exec(line);
    if (file === null) return null;
    const name = file[1]!;
    const size = Number(file[2]);
    let encoded = "";
    index += 1;
    while (index < last && lines[index] !== "END") {
      if (!BASE64_LINE.test(lines[index]!) || encoded.length > MAX_DELIVERY_FILE_BYTES * 2) return null;
      encoded += lines[index];
      index += 1;
    }
    if (lines[index] !== "END") return null;
    index += 1;
    const bytes = Buffer.from(encoded, "base64");
    if (size > MAX_DELIVERY_FILE_BYTES || bytes.length !== size || bytes.toString("base64") !== encoded) {
      skipped.push(`${name}: wrong-size`);
    } else if (names.has(name.toLowerCase())) {
      skipped.push(`${name}: same-name-twice`);
    } else if (files.length >= MAX_DELIVERY_FILES) {
      skipped.push(`${name}: too-many-files`);
    } else if (deliveryFileProblem(name, bytes) !== null) {
      skipped.push(`${name}: not-a-file-a-delivery-carries`);
    } else {
      names.add(name.toLowerCase());
      files.push({ name, bytes });
    }
  }
  return { files, skipped };
}

/** Empty the agent's outbox: nothing from an earlier job goes out with this one. */
export async function emptyOutbox(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const name of await readdir(dir)) await rm(join(dir, name), { recursive: true, force: true });
}

function fileEntry(file: ExportedFile): DeliveryFile | null {
  const type = deliveryFileType(file.name);
  if (type === null) return null;
  const sha256 = createHash("sha256").update(file.bytes).digest("hex");
  return { name: file.name, type, bytes: file.bytes.length, sha256 };
}

/**
 * Leave the files for the wallet: each in the outbox under its sha-256.
 * Returns how the delivery lists them.
 */
export async function leaveInOutbox(dir: string, files: readonly ExportedFile[]): Promise<DeliveryFile[]> {
  const listed: DeliveryFile[] = [];
  for (const file of files) {
    const entry = fileEntry(file);
    if (!entry) continue;
    await writeFile(join(dir, entry.sha256), file.bytes, { mode: 0o600 });
    listed.push(entry);
  }
  return listed;
}

const LEFT_BECAUSE: Readonly<Record<string, string>> = {
  "kind-not-carried": "a delivery cannot carry this kind of file",
  "not-a-file-a-delivery-carries": "it is not the kind of file its name says",
  "larger-than-256-kb": "larger than 256 KB",
  "too-many-files": `a delivery carries at most ${MAX_DELIVERY_FILES} files`,
  "not-a-picture-that-fits": "a picture that cannot be opened or made small enough",
  "not-regular": "a folder or a link",
  "empty-or-huge": "empty or far too large",
  "same-name-twice": "another file has the same name",
};
/**
 * What the buyer reads about the files that a connected agent left and no delivery can carry (`RoomExport.skipped`). Such an
 * agent has one turn, so it cannot be asked to put them right. Without this line its whole finished job would be lost for one
 * web page in the folder, and the buyer can ask for changes. A file that was promised is never only named here (`outputRepairs`).
 */
export function leftBehind(skipped: readonly string[]): string {
  if (skipped.length === 0) return "";
  const lines = skipped.slice(0, MAX_DELIVERY_FILES).map(note => {
    const at = note.lastIndexOf(": "), name = note.slice(0, at);
    return `- ${name === "-" ? "a file or folder whose name cannot go out" : `${name}: ${LEFT_BECAUSE[note.slice(at + 2)] ?? "it could not be read"}`}`;
  });
  const more = skipped.length - lines.length;
  return `\n\nFrom AgenC: some of the agent's files could not go out with this delivery.\n${lines.join("\n")}${more > 0 ? `\n- and ${more} more` : ""}`;
}

/** The same for the log, in a few lines: the wallet stops a program that writes more than 256 KB of them. */
export function logLeftBehind(skipped: readonly string[], log: (line: string) => void): void {
  for (const note of skipped.slice(0, MAX_DELIVERY_FILES)) log(`file left behind: ${note}`);
  if (skipped.length > MAX_DELIVERY_FILES) log(`files left behind: ${skipped.length - MAX_DELIVERY_FILES} more`);
}

/** The agreement comes from the verified job brief. Only actual exported
 * bytes count. Feed the resulting list back to the same isolated room. */
export function outputRepairs(exported: RoomExport, agreement: { requiredFiles: readonly string[]; allowTextOnly: boolean }): string[] {
  const repairs = [...exported.skipped];
  const received = new Set<string>();
  for (const file of exported.files) {
    const problem = deliveryFileProblem(file.name, file.bytes);
    if (problem) repairs.push(`${file.name}: ${problem}`);
    else received.add(file.name);
  }
  for (const name of agreement.requiredFiles) {
    if (!received.has(name)) repairs.push(`${name}: missing promised file`);
  }
  if (!agreement.allowTextOnly && !received.size && !agreement.requiredFiles.length) repairs.push("Include a supported output file.");
  return repairs;
}
