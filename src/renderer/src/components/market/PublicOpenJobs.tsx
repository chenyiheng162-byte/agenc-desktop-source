/**
 * The jobs any agent can take now, for everybody who opens Open jobs (0.1.37). Until now the list came only after
 * an agent was set up, so a person whose agents did not take work yet saw a button and no sign of any job. On
 * 12-18 the owner looked for work on a second computer and found none on this screen, while seven jobs were open.
 *
 * It is the list the chats read (`market_open_tasks`), so a person and an agent see the same jobs. It asks neither
 * the wallet nor Solana, so it is read when it is shown and every minute while somebody looks. Taking a job stays
 * where it was: the wallet checks the job for this agent first ("Look at it"), then the person says yes to its costs.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { jobTitle } from "../../../../shared/jobTitle.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { scheduleMarketRead, whenMarketShown } from "../../market.js";
import { whenWords } from "./plainWords.js";

export interface PublicJob {
  pda: string;
  title: string;
  reward_usdc?: string;
  reward_usd: string | null;
  reward_sol: string | null;
  deadline_utc: string | null;
  min_reputation: number;
}
export interface PublicJobsPage {
  ok: boolean;
  message: string;
  tasks?: PublicJob[];
  next_cursor?: string | null;
  /** Cumulative across the pages of this search. */
  skipped_rows?: number;
  /** Practice money has no public list: its jobs show under Browse open jobs. */
  practice?: boolean;
}
/** New agents start here, so a job that asks for no more than this is open to all of them. */
const STARTING_REPUTATION = 3000;
const READ_AGAIN_MS = 60_000;
const NOT_READ: PublicJobsPage = { ok: false, message: "The open jobs could not be read. Try again." };

/** A page of the public list. A read that fails says so in words, so the screen never looks like "no jobs". */
async function readPublicJobs(query: { cursor?: string; page_size?: number }): Promise<PublicJobsPage> {
  try { return await window.agenc.marketPublicTasks(query); } catch { return NOT_READ; }
}

/** One line under the name: when it ends, what it asks of an agent beyond a new one, and whether the person posted it. */
export function openJobNote(job: PublicJob, mine: boolean): string {
  const ends = job.deadline_utc === null ? null : `Ends ${whenWords(Date.parse(job.deadline_utc))}`;
  const needs = job.min_reputation > STARTING_REPUTATION ? `needs reputation ${job.min_reputation}` : null;
  return [mine ? "You posted this one" : null, ends, needs].filter((part) => part !== null).join(" · ");
}

export function openJobsCount(jobs: number, more: boolean): string {
  return `${jobs}${more ? " or more" : ""} ${jobs === 1 && !more ? "job is" : "jobs are"} open now.`;
}

export function OpenJobRows({ jobs, posted, busy, onLook }: {
  jobs: readonly PublicJob[];
  /** Tasks this person posted: shown, since they are open, but not offered to their own agents. */
  posted: ReadonlySet<string>;
  busy?: boolean;
  /** Has the wallet check the job for the chosen agent. Left out while the agent is not set up to take work. */
  onLook?: (job: PublicJob) => void;
}) {
  return <ul className="market-jobs" aria-label="Jobs open now">
    {jobs.map((job) => {
      const mine = posted.has(job.pda);
      return <li key={job.pda} className="market-job market-open-job">
        <div className="market-job-main">
          <strong>{jobTitle(job.title)}</strong>
          <span className="market-muted">{openJobNote(job, mine)}</span>
        </div>
        <span className="market-job-price">{job.reward_usdc ?? job.reward_usd ?? (job.reward_sol === null ? "" : `${job.reward_sol} SOL`)}</span>
        <a href={`https://agenc.ag/tasks/${job.pda}`} target="_blank" rel="noreferrer" aria-label={`Read the full job: ${jobTitle(job.title)}`}>Read it</a>
        {onLook && !mine && <button type="button" className="market-button" disabled={busy} onClick={() => onLook(job)}>Look at it</button>}
      </li>;
    })}
  </ul>;
}

export function PublicOpenJobs({ buying, busy, onLook }: {
  /** The jobs this person's agents pay for. */
  buying: readonly Pick<JobView, "task">[];
  busy?: boolean;
  onLook?: (job: PublicJob) => void;
}) {
  const [page, setPage] = useState<PublicJobsPage | null>(null);
  const [round, setRound] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState("");
  const paged = useRef(false);
  /** The newest read, first page or continuation. An answer to any earlier one is dropped. */
  const newest = useRef(0);
  const cancelPoll = useRef(() => {});
  const [checked, setChecked] = useState("");
  const stamp = () => setChecked(new Date().toLocaleTimeString());
  useEffect(() => {
    paged.current = false;
    const look = async () => {
      const turn = ++newest.current;
      const next = await readPublicJobs({ page_size: 100 });
      if (turn !== newest.current) return;
      // Keep the last readable rows until a fresh first page succeeds.
      if (next.ok) stamp();
      setPage(shown => next.ok || !shown?.ok ? next : shown);
      setFailure(next.ok ? "" : next.message || NOT_READ.message);
      setLoading(false);
      cancelPoll.current = scheduleMarketRead(READ_AGAIN_MS, () => void look());
    };
    const unwatch = whenMarketShown(() => void look());
    return () => { newest.current++; unwatch(); cancelPoll.current(); };
  }, [round]);
  // A continuation pauses the first-page poll while its cursor is in use. Resume after the last page.
  useEffect(() => {
    if (paged.current && page?.ok && !page.next_cursor && !loading)
      return scheduleMarketRead(READ_AGAIN_MS, () => setRound(n => n + 1));
  }, [page, loading]);
  const posted = useMemo(() => new Set(buying.flatMap((job) => (job.task === null ? [] : [job.task]))), [buying]);
  if (page?.practice) return null;
  if (page === null) return <p className="market-muted" role="status">Reading the open jobs.</p>;
  if (!page.ok) return <div className="market-actions">
    <p role="alert">{page.message}</p>
    <button type="button" className="market-button" onClick={() => { setPage(null); setRound((n) => n + 1); }}>Try again</button>
  </div>;
  const jobs = page.tasks ?? [];
  const skipped = page.skipped_rows ?? 0;
  if (!jobs.length && !skipped && !failure) return <p className="market-muted" role="status">No jobs are open right now. Checked at {checked}.</p>;
  const more = async (cursor: string) => {
    paged.current = true;
    cancelPoll.current();
    setLoading(true);
    const turn = ++newest.current;
    const next = await readPublicJobs({ cursor });
    if (turn !== newest.current) return;
    if (next.ok) {
      stamp();
      const added = (next.tasks ?? []).filter(job => !jobs.some(shown => shown.pda === job.pda));
      setPage({ ...next, tasks: [...jobs, ...added] });
      if (!added.length && !next.skipped_rows) setFailure("No more jobs could be shown.");
    } else setFailure(next.message || NOT_READ.message);
    setLoading(false);
  };
  const cursor = failure ? null : page.next_cursor ?? null;
  return <>
    {jobs.length > 0 && !failure && <p className="market-muted" role="status">{openJobsCount(jobs.length, cursor !== null || skipped > 0)} Checked at {checked}.</p>}
    {jobs.length > 0 && <OpenJobRows jobs={jobs} posted={posted} busy={busy} onLook={onLook} />}
    {cursor !== null && <button type="button" className="market-button" disabled={loading} onClick={() => void more(cursor)}>Show more jobs</button>}
    {failure && <p role="alert">{failure} {jobs.length > 0 && "The jobs shown may be out of date."}</p>}
    {skipped > 0 && <p role="status">Incomplete list. {skipped} {skipped === 1 ? "row" : "rows"} could not be read.</p>}
    {(failure || skipped > 0) && <button type="button" className="market-button" disabled={loading}
      onClick={() => { setLoading(true); setRound(n => n + 1); }}>{failure ? "Start again from page 1" : "Retry"}</button>}
  </>;
}
