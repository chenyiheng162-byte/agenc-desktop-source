import { OUTPUT_AGREEMENT_CRITERION, outputAgreementFromSpec } from "../../../../vendor/agenc-wallet/job-exchange.js";
import { shownWords } from "../../../../shared/strangersWords.js";

/**
 * What a delivery has to have, one line each, as the buyer wrote it. The wallet adds a line of its own about files to every
 * order ("Agreed outputs v1: ..."). It is said in words, and not at all where it asks for nothing.
 */
export function askedChecks(acceptance: readonly string[] | null | undefined): string[] {
  return (acceptance ?? []).flatMap((line) => {
    if (!line.startsWith(OUTPUT_AGREEMENT_CRITERION)) return line.trim() === "" ? [] : [shownWords(line)];
    let asked: ReturnType<typeof outputAgreementFromSpec>;
    // One that cannot be read stays as it was written.
    try { asked = outputAgreementFromSpec({ acceptance: [line] }); } catch { return [shownWords(line)]; }
    const files = asked?.requiredFiles ?? [];
    return files.length === 1 ? [`This file has to come: ${files[0]!}`] : files.length > 1 ? [`These files have to come: ${files.join(", ")}`]
      : asked?.allowTextOnly === false ? ["At least one file has to come."] : [];
  });
}
