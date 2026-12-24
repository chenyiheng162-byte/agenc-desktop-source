/**
 * What the money of a job an agent takes is called: the same on the card in Market, on the card in a chat and in the
 * agent's answer. The names say what becomes of it.
 */
export const DEPOSIT = "Deposit";
export const HELD_UNTIL_OVER = "Held until the job is over";
export const AGENT_RECORD = "Your agent's marketplace record, once";

/** The wallet's names for the transfers of such a job. A name that is not here is shown as it is. */
const TRANSFERS: ReadonlyMap<string, string> = new Map([
  ["claim deposit", DEPOSIT],
  ["claim deposit returned or paid", DEPOSIT],
  ["claim rent", HELD_UNTIL_OVER],
  ["claim rent and remaining balance returned", "Held for the job"],
  ["worker record rent", AGENT_RECORD],
  ["first worker record cost", AGENT_RECORD],
  ["cleanup reward", "Reward for closing it"],
]);

export function transferLabel(label: string): string {
  return TRANSFERS.get(label.toLowerCase()) ?? label;
}
