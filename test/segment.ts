// node test/segment.ts: the index files, with no node. Random addresses and blocks are written a thousand blocks
// at a time, as the walk does, merged as they pile up, and every address is then looked up and must give back
// exactly the blocks it was given. Also: a store opened again finds the same, and half-written files are cleared.
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store, WINDOW } from "../src/store.ts";

let seed = 7;
const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
const addrs = Array.from({ length: 400 }, (_, i) => (i + 1).toString(16).padStart(8, "0") + "ab".repeat(16));
const dir = mkdtempSync(join(tmpdir(), "iwh-"));
const truth = new Map<string, number[]>();
let store = new Store(dir);
const WINDOWS = 123; // 123,000 blocks: one file of 100,000, two of 10,000, three of 1,000
for (let w = 0; w < WINDOWS; w++) {
  const seen = new Map<string, number[]>();
  for (let b = w * WINDOW; b < (w + 1) * WINDOW; b++) {
    const n = rnd(4);
    for (let k = 0; k < n; k++) {
      // a few addresses are in most blocks, most are in few
      const a = addrs[rnd(10) < 3 ? rnd(5) : rnd(addrs.length)];
      const l = seen.get(a) ?? [];
      if (l[l.length - 1] !== b) l.push(b);
      seen.set(a, l);
    }
  }
  for (const [a, l] of seen) truth.set(a, [...(truth.get(a) ?? []), ...l]);
  store.add(w * WINDOW, (w + 1) * WINDOW - 1, seen);
}
const fail = (m: string) => {
  console.log("FAIL", m);
  process.exit(1);
};
const check = (s: Store, what: string) => {
  if (s.to !== WINDOWS * WINDOW - 1) fail(`${what}: indexed to ${s.to}`);
  for (const a of addrs) {
    const got = s.blocks("0x" + a), want = truth.get(a) ?? [];
    if (got.length !== want.length || got.some((b, i) => b !== want[i])) fail(`${what}: ${a} gave ${got.length} blocks, wanted ${want.length}`);
  }
  if (s.blocks("0x" + "ff".repeat(20)).length) fail(`${what}: an address never seen gave blocks`);
};
check(store, "as written");
if (store.files !== 6) fail(`${store.files} files, wanted 6 (1 of 100,000 blocks, 2 of 10,000, 3 of 1,000)`);
writeFileSync(join(dir, "seg-000123000-000123999.iwh.tmp"), "half");
store = new Store(dir);
check(store, "opened again");
if (readdirSync(dir).some(f => f.endsWith(".tmp"))) fail("a half-written file was left");
console.log(`ok: ${addrs.length} addresses over ${WINDOWS * WINDOW} blocks in ${store.files} files, every one found again`);
