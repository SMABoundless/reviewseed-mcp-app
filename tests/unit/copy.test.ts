import { test } from "node:test";
import assert from "node:assert/strict";
import { copyText } from "../../src/copy.js";

test("copying by selection is tried first and is enough on its own", async () => {
  let modern = 0;
  const ok = await copyText("W1", { bySelection: () => true, byClipboard: async () => { modern++; } });
  assert.equal(ok, true);
  assert.equal(modern, 0);
});

test("the modern clipboard is used when copying by selection is refused or throws", async () => {
  const seen: string[] = [];
  const byClipboard = async (t: string) => { seen.push(t); };
  assert.equal(await copyText("W2", { bySelection: () => false, byClipboard }), true);
  assert.equal(await copyText("W3", { bySelection: () => { throw new Error("blocked"); }, byClipboard }), true);
  assert.deepEqual(seen, ["W2", "W3"]);
});

test("the copy reports failure when both routes fail", async () => {
  const blocked = async () => { throw new Error("NotAllowedError"); };
  assert.equal(await copyText("W4", { bySelection: () => false, byClipboard: blocked }), false);
  assert.equal(await copyText("W5", { bySelection: () => false }), false);
});
