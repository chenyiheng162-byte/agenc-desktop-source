import { useMemo, useState } from "react";
import { ansiSpans } from "./ansi.js";
import type { StepPart } from "./types.js";

export const COMMAND_OUTPUT_CAP = 64 * 1024;
export interface CommandOutputProps {
  /** exitCode is an optional addition to section 3.1. Never infer it from state. */
  readonly part: StepPart & { readonly exitCode?: number };
}
export function CommandOutput({ part }: CommandOutputProps) {
  const [wrap, setWrap] = useState(true);
  const output = part.output ?? "";
  const bounded = output.slice(-COMMAND_OUTPUT_CAP);
  const spans = useMemo(() => ansiSpans(bounded), [bounded]);
  const dropped = part.outputDropped || output.length > COMMAND_OUTPUT_CAP;
  const exitKnown = part.exitCode !== undefined && Number.isInteger(part.exitCode);
  return <section className="tl-part tl-command" aria-label="Command output">
    <div className="tl-command-bar"><button type="button" aria-pressed={wrap} onClick={() => setWrap((value) => !value)}>Wrap lines</button></div>
    {dropped ? <p className="tl-output-dropped">Earlier output was dropped.</p> : null}
    <pre className="tl-terminal" data-wrap={wrap} tabIndex={0} aria-label={`Output for ${part.title}`}><code>{spans.length ? spans.map((span, i) => <span key={i} style={span.style.color && !span.style.backgroundColor ? {
      ...span.style, color: `color-mix(in srgb, ${span.style.color}, var(--ui-text) var(--tl-ansi-ink, 0%))`,
    } : span.style}>{span.text}</span>) : part.state === "running" ? "Waiting for output…" : "No output reported."}</code></pre>
    {exitKnown && <footer className="tl-muted">Exit code {part.exitCode}</footer>}
  </section>;
}
