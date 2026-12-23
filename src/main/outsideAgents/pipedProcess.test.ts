import { expect, it } from "vitest";
import { spawnPiped } from "./pipedProcess.js";

/** What a program printed, line by line, up to its exit. */
async function linesOf(program: string): Promise<string[]> {
  const child = spawnPiped(process.execPath, ["-e", program], { cwd: process.cwd(), env: {} });
  const lines: string[] = [];
  child.onLine(line => lines.push(line));
  await new Promise<void>(resolve => child.onExit(() => resolve()));
  await new Promise(resolve => setTimeout(resolve, 50));
  return lines;
}

// Text copied from a web page or a document can hold U+2028 or U+2029. JSON leaves both as they are inside a text.
it("hands on a message with a line separator in its text as one line", async () => {
  const message = { type: "assistant", text: "first second third" };
  const lines = await linesOf(`process.stdout.write(${JSON.stringify(JSON.stringify(message))} + "\\n")`);
  expect(lines.map(line => JSON.parse(line))).toEqual([message]);
});

it("keeps a character that arrives in two pieces, a line ending of either kind and a last line without one", async () => {
  const lines = await linesOf(`
    const bytes = Buffer.from("a é b\\r\\n\\nlast");
    process.stdout.write(bytes.subarray(0, 3));
    setTimeout(() => process.stdout.write(bytes.subarray(3)), 40);`);
  expect(lines).toEqual(["a é b", "", "last"]);
});
