import { expect, it } from "vitest";
import { MAX_DELIVERY_FILE_BYTES } from "../../../vendor/agenc-wallet/delivery-files.js";
import { answerFile } from "./files.js";

it("replaces a draft with at least half its bytes, even at the file limit", () => {
  const name = "notes.txt", body = "Notes\nCafé\n";
  const other = Array.from({ length: 7 }, (_, i) => ({ name: i + ".txt", bytes: Buffer.from("ok") }));
  const save = (length: number, text = body, skipped: string[] = []) => answerFile(name, "Replace notes.txt\r\n" + text,
    { files: [{ name, bytes: Buffer.alloc(length, 65) }, ...other], skipped }, "agenc://files/");
  const twice = 2 * Buffer.byteLength(body);
  expect(save(twice + 1)).toBeNull();
  expect(save(1, "I cannot do it.\nNo findings.")).toBeNull();
  expect(save(1, body + "\0")).toBeNull();
  expect(save(1, body.padEnd(MAX_DELIVERY_FILE_BYTES - 2, "x"))).toBeNull();
  expect(save(1, body, ["Notes.txt: same-name-twice"])).toBeNull();
  const saved = save(twice);
  expect(saved?.file.bytes).toEqual(Buffer.from(body));
  expect(saved?.files).toEqual([saved?.file, ...other]);
});
