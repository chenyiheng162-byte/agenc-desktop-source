import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { commandLine, exactText, spellOutHidden } from "../../../shared/exactText.js";
import { shownWords } from "../../../shared/strangersWords.js";
import { mcpServerName } from "../../../shared/toolNames.js";
import { elicitationLinkOf } from "./elicitationLink.js";
import "./permission-request.css";

const recordOf = (input: unknown): Record<string, unknown> =>
  input !== null && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
const isWords = (value: unknown): value is readonly string[] => Array.isArray(value) && value.length > 0 && value.every(word => typeof word === "string");

/** The command, typed text, file, address or search a call names, whole and unchanged. Null when it names none. */
export function approvalSubject(input: unknown): string | null {
  if (typeof input === "string") return input.trim().length > 0 ? input : null;
  const record = recordOf(input);
  for (const key of ["command", "cmd"]) {
    const command = record[key];
    if (typeof command === "string" && command.trim().length > 0) return command;
    if (isWords(command)) return commandLine(command);
  }
  for (const key of ["chars", "file_path", "path", "url", "pattern", "query"]) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

/** Whose tool a call uses, and where, with what and with which extra access it runs, when it says so. A yes covers that too: one short line each. */
export function approvalTerms(input: unknown, cwd?: string, toolName?: string): readonly string[] {
  const record = recordOf(input);
  const server = mcpServerName(toolName ?? "");
  const text = (key: string): string | undefined => {
    const value = record[key];
    return typeof value === "string" && value.trim().length > 0 ? value : undefined;
  };
  const folder = text("workdir") ?? text("cwd");
  const shell = text("shell");
  // Where a web address goes when its own text does not say: a user name before the host, a lookalike letter.
  const url = text("url");
  const link = elicitationLinkOf(url);
  // Core's spelling, then Codex's.
  const access = recordOf(record.additional_permissions ?? record.additionalPermissions);
  const files = recordOf(access.file_system ?? access.fileSystem);
  return [
    ...(server !== null ? [`Server: ${server}`] : []),
    ...(folder !== undefined && folder.replace(/[\\/]+$/, "") !== cwd?.replace(/[\\/]+$/, "") ? [`Folder: ${folder}`] : []),
    ...(shell !== undefined ? [`Shell: ${shell}`] : []),
    ...(link.valid && (link.credentials || !url!.toLowerCase().includes(`//${link.host}`)) ? [`Host: ${link.host}`] : []),
    ...(recordOf(access.network).enabled === true ? ["Network access"] : []),
    ...(isWords(files.read) ? [`Read access: ${files.read.join(", ")}`] : []),
    ...(isWords(files.write) ? [`Write access: ${files.write.join(", ")}`] : []),
    ...(record.detach === true ? ["Keeps running after this chat"] : []),
  ].map(spellOutHidden);
}

/**
 * The words a yes is about, as they are: line breaks stay, characters that do not show are written out, nothing is cut. A text
 * longer than its frame scrolls there and says so.
 */
export function ApprovalText({ text, id, className = "permission-request-summary", prose = false, label }: {
  readonly text: string;
  readonly id?: string;
  readonly className?: string;
  /** Sentences, not a command: a job's request, a service's description. */
  readonly prose?: boolean;
  readonly label?: string;
}): ReactNode {
  const Frame = prose ? "blockquote" : "div";
  // Sentences follow the rule for a stranger's words: the text itself says where something was hidden.
  const shown = (prose ? shownWords(text) : exactText(text)).replace(/^(?:[ \t]*\n)+|\s+$/g, "");
  const hidden = prose ? undefined : shown.match(/<U\+[0-9A-F]{4,6}>/g)?.find(mark => !text.includes(mark));
  const frame = useRef<HTMLElement>(null);
  const [longer, setLonger] = useState(false);
  useLayoutEffect(() => {
    const node = frame.current;
    if (node === null) return;
    const measure = (): void => setLonger(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [shown]);
  return <>
    <Frame ref={frame as RefObject<HTMLQuoteElement & HTMLDivElement>} id={id} className={className} dir={prose ? "auto" : "ltr"} aria-label={label} tabIndex={longer ? 0 : undefined}>{shown}</Frame>
    {longer && <p className="approval-text-note">Scroll to read all of it.</p>}
    {hidden !== undefined && <p className="approval-text-note">Characters that do not show are written out, like {hidden}.</p>}
  </>;
}
