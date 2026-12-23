/** Public mainnet amounts only. No owner connection, private profile or signer. */
export interface PublicAmounts {
  lamports: bigint;
  token: { units: bigint; frozen: boolean } | null;
}

function amount(value: bigint, decimals: number, min: number) {
  if (typeof value !== "bigint" || value < 0n || value > 0xffffffffffffffffn) throw Error("Invalid amount");
  const digits = value.toString().padStart(decimals + 1, "0");
  const fraction = digits.slice(-decimals).replace(/0+$/, "").padEnd(min, "0");
  return digits.slice(0, -decimals) + (fraction ? "." + fraction : "");
}

export function balanceQuestion({ lamports, token }: PublicAmounts, checkedAt: Date) {
  if (token !== null && typeof token.frozen !== "boolean") throw Error("Unknown token state");
  const sol = amount(lamports, 9, 0) + " SOL";
  const usdc = token === null ? "No USDC account" : amount(token.units, 6, 2) + " USDC" + (token.frozen ? " frozen" : "");
  const heading = "Worker wallet · " + usdc + " · " + sol;
  const options = [
    { label: "USDC details", detail: token === null ? "This worker has no associated USDC account." :
      usdc + " in this worker’s associated account. " + (token.frozen ? "The tokens cannot move." :
        "This balance excludes deposits already held in jobs. It does not measure earnings.") },
    { label: "SOL for fees", detail: sol + " in the worker account. Network fees use SOL. Deposits are held separately. Check a current quote for the cost." },
  ];
  return { ok: true, network: "mainnet", checkedAt: checkedAt.toISOString(), heading, options };
}
