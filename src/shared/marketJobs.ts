/**
 * Reading every job the wallet lists, page by page (agenc-protocol #357).
 *
 * `jobs.list` gives at most one page, newest first; `before` names the last
 * job of the page before, and the next page starts after it. A page shorter
 * than asked for is the last one. Before that, only the newest jobs were
 * ever read, so an older job that still waited for something (a delivery, a
 * turn-down to dispute) could drop out of sight behind newer ones.
 *
 * A wallet from before paging leaves `before` out and gives the first page
 * again: a page that brings nothing new ends the read, so that is read once.
 * There is no cap on how many pages: an older job is never left out of a
 * list, however long.
 */

/** Jobs asked for in one page: the wallet's own default, well inside its largest. */
export const JOBS_PAGE = 50;

export interface JobsPage {
  readonly limit: number;
  readonly before?: string;
}

export async function listAllJobs<Job extends { readonly id: string }>(
  read: (page: JobsPage) => Promise<{ readonly jobs: readonly Job[] }>,
  options: { readonly pageSize?: number; readonly maxPages?: number } = {},
): Promise<Job[]> {
  const pageSize = options.pageSize ?? JOBS_PAGE;
  const maxPages = options.maxPages ?? Number.POSITIVE_INFINITY;
  const all: Job[] = [];
  const seen = new Set<string>();
  let before: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const { jobs } = await read(before === undefined ? { limit: pageSize } : { limit: pageSize, before });
    let fresh = 0;
    for (const job of jobs) {
      if (seen.has(job.id)) continue;
      seen.add(job.id);
      all.push(job);
      fresh += 1;
    }
    const last = jobs.at(-1)?.id;
    if (jobs.length < pageSize || fresh === 0 || last === undefined || last === before) break;
    before = last;
  }
  return all;
}

/** Delivery is due at the first limit. The escrow clock still governs refunds and releases. Unix seconds, 0 for none. */
export function deliveryDeadline(brief?: number, escrow?: number): number {
  const valid = (at?: number): at is number => at !== undefined && Number.isSafeInteger(at) && at > 0 && at <= 8_640_000_000_000;
  return valid(brief) ? valid(escrow) ? Math.min(brief, escrow) : brief : valid(escrow) ? escrow : 0;
}

/** Before a claim the wallet supplies the verified brief as JSON. Read only the wallet's delivery clause, never the request. */
export function workDeadline(job: { listing?: string | null; brief: string; deadline: number }): number {
  if (job.listing && job.brief) try {
    const spec = JSON.parse(job.brief);
    const line = spec?.deliverable ?? (Array.isArray(spec?.deliverables) ? spec.deliverables[0] : undefined);
    const match = typeof line === "string" && /^Put the complete result in your submission\. The buyer reads exactly what you submit\. Deliver by (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.000Z)\. The buyer has \d+ seconds to review the submission\.(?: Workers need reputation of at least \d+ and capability mask \d+\.)?(?: The escrow deadline is \d+ seconds after funding\.)?$/.exec(line);
    if (match && new Date(match[1]!).toISOString() === match[1]) return deliveryDeadline(Date.parse(match[1]!) / 1000, job.deadline);
  } catch { /* Older or shortened briefs may have no readable terms. */ }
  return job.deadline;
}
