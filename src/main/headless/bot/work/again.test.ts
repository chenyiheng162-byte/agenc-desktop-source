/** What an answer says in words and in its field `again` has to be the same. A strict bot goes by the field alone. */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { WalletClientError } from "../../../../vendor/agenc-wallet/socket-client.js";
import { answerOf } from "../answers.js";
import { refusal } from "./module.js";

const here = dirname(fileURLToPath(import.meta.url));
/** Trying the same once more, or that it is no use. */
const ONCE_MORE = /\bagain\b/i, FOR_GOOD = /\bany more\b|\bfor good\b|\bis over\b/i;

/** Every text a piece of code can become, as far as it stands in the code. */
function texts(node: ts.Expression): string[] {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isTemplateExpression(node)) return [node.head.text + node.templateSpans.map(span => span.literal.text).join(" ")];
  if (ts.isConditionalExpression(node)) return [...texts(node.whenTrue), ...texts(node.whenFalse)];
  return ts.isParenthesizedExpression(node) ? texts(node.expression) : [];
}
interface Refusal { at: string; words: string[]; again: string[] }
function refusals(file: string): Refusal[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true), found: Refusal[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && node.expression.getText() === "BotFailure" && node.arguments) {
      const [, words, again] = node.arguments;
      found.push({ at: `${file.split("/").at(-1)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`, words: words ? texts(words) : [], again: again ? texts(again) : ["never"] });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("again, in words and in the field", () => {
  it("is the same in every refusal of this part", () => {
    const all = readdirSync(here).filter(name => /(?<!\.test)\.ts$/.test(name)).flatMap(name => refusals(join(here, name)));
    expect(all.length).toBeGreaterThan(20);
    for (const { at, words, again } of all) {
      expect(again.length, at).toBeGreaterThan(0);
      if (words.some(text => ONCE_MORE.test(text))) expect(again, at).not.toContain("never");
      if (words.length > 0 && words.every(text => FOR_GOOD.test(text))) expect(again, at).toEqual(["never"]);
    }
  });
  it("is the same for every reason the wallet service gives against a named job", () => {
    const said = (code: string, retryable: boolean) => refusal({ task: "t", code, message: "", retryable }, "t");
    // What only the network does not know yet, and what somebody can change.
    for (const [code, retryable] of [["missing", false], ["registration", false], ["funds", false], ["unavailable", true], ["occupied", true], ["held", true]] as const) expect(said(code, retryable).again, code).toBe("later");
    // What the job is. A room is a word of AgenC Desktop: here it means tools this bot does not have.
    for (const [code, retryable] of [["closed", false], ["expired", false], ["late", false], ["released", false], ["reputation", false], ["capability", false], ["bid_only", false], ["policy", false], ["room", true]] as const) expect(said(code, retryable).again, code).toBe("never");
  });
  it("is the same for what the wallet service says of a step", () => {
    for (const [code, message] of [
      ["NOT_AVAILABLE", "The take did not reach the network. Nothing was sent and nothing was spent. Take it again."],
      ["NOT_AVAILABLE", "The submission did not reach the network. Nothing was sent and nothing was spent. Submit it again."],
      ["NOT_AVAILABLE", "The network refused the submission. Only its network fee was spent. Submit it again."],
      ["NOT_AVAILABLE", "The network refused the claim. Only its network fee was spent. Check the job before taking it again."],
      ["NOT_AVAILABLE", "The worker could not confirm this action. Refresh the jobs before trying again."],
      ["NOT_AVAILABLE", "The job's text could not be read. Try again in a minute."],
      ["NOT_ALLOWED", "This job is no longer available to take."],
      ["NOT_ALLOWED", "This job was given back."],
      ["NOT_FOUND", "This agent does not hold this job."],
      ["NETWORK", "The network could not be reached. Try again in a moment."],
      ["PRICE_CHANGED", "The dollar price moved. Review a new quote."],
      ["INTERNAL", "Something went wrong inside the wallet. Nothing was changed by this request."],
    ] as const) {
      const answer = answerOf(new WalletClientError(code, message));
      if (ONCE_MORE.test(answer.message)) expect(answer.again, message).not.toBe("never");
      else expect(answer.again === "never", message).toBe(["NOT_ALLOWED", "NOT_FOUND"].includes(code));
      if (answer.again !== "never") expect(answer.error, message).not.toBe("failed");
    }
  });
});
