import { jobTitle as titleOf, UNTITLED_JOB } from "../vendor/agenc-wallet/job-title.js";
import { plainName } from "./strangersWords.js";

export { UNTITLED_JOB };

/** The title to show for a job or task: the wallet client's rule, once nothing unseen is left in it. */
export function jobTitle(raw: unknown): string {
  return titleOf(typeof raw === "string" ? plainName(raw) : raw);
}
