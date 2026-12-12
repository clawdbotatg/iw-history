import { mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { merge, Segment, Writer } from "./segment.ts";

/**
 * The index on disk: a folder of segment files, each a run of blocks, together covering block START to `to` with
 * no gap. New blocks arrive a thousand at a time as a small file; ten small files side by side become one of
 * 10,000 blocks, ten of those one of 100,000, ten of those one of a million. So the whole chain is a few dozen
 * files, and one address is a few dozen lookups.
 */
export const WINDOW = 1000;
const SIZES = [10_000, 100_000, 1_000_000];
const name = (from: number, to: number) => `seg-${String(from).padStart(9, "0")}-${String(to).padStart(9, "0")}.iwh`;

export class Store {
  readonly dir: string;
  readonly start: number;
  private segs: Segment[] = [];
  constructor(dir: string, start = 0) {
    this.dir = dir;
    this.start = start;
    mkdirSync(dir, { recursive: true });
    for (const f of readdirSync(dir)) {
      // a file left half-written by a stop
      if (f.endsWith(".tmp") || f.endsWith(".tbl")) unlinkSync(join(dir, f));
      else if (f.endsWith(".iwh")) this.segs.push(new Segment(join(dir, f)));
    }
    this.segs.sort((a, b) => a.from - b.from || b.to - a.to);
    // a merge that was stopped after its big file appeared but before the small ones were removed: the big one wins
    const keep: Segment[] = [];
    for (const s of this.segs) {
      const over = keep[keep.length - 1];
      if (over && s.from >= over.from && s.to <= over.to) {
        s.close();
        unlinkSync(s.path);
      } else keep.push(s);
    }
    this.segs = keep;
  }
  /** The last block indexed with no gap before it (start - 1 when there is nothing yet). */
  get to(): number {
    let at = this.start - 1;
    for (const s of this.segs) {
      if (s.from !== at + 1) break;
      at = s.to;
    }
    return at;
  }
  get files(): number {
    return this.segs.length;
  }
  /** A new run of blocks: each address (40 hex characters, lowercase) and the blocks it was seen in. */
  add(from: number, to: number, seen: Map<string, number[]>): void {
    const path = join(this.dir, name(from, to));
    const w = new Writer(path, from, to);
    for (const k of [...seen.keys()].sort()) w.add(Buffer.from(k, "hex"), seen.get(k)!.sort((a, b) => a - b));
    w.close();
    this.segs.push(new Segment(path));
    this.segs.sort((a, b) => a.from - b.from);
    this.compact();
  }
  private compact(): void {
    for (const size of SIZES) {
      for (;;) {
        // the first full group: files smaller than `size` that together cover one whole multiple of it
        let group: Segment[] | null = null;
        for (let i = 0; i < this.segs.length && !group; i++) {
          const s = this.segs[i];
          if (s.from % size !== 0 || s.to - s.from + 1 >= size) continue;
          const end = s.from + size - 1;
          let j = i, at = s.from - 1;
          while (j < this.segs.length && this.segs[j].from === at + 1 && this.segs[j].to <= end) at = this.segs[j++].to;
          if (at === end) group = this.segs.slice(i, j);
        }
        if (!group) break;
        const path = join(this.dir, name(group[0].from, group[group.length - 1].to));
        merge(group, path);
        for (const s of group) {
          s.close();
          unlinkSync(s.path);
        }
        this.segs = this.segs.filter(s => !group!.includes(s));
        this.segs.push(new Segment(path));
        this.segs.sort((a, b) => a.from - b.from);
      }
    }
  }
  /** Every indexed block this address was seen in, in order. */
  blocks(address: string): number[] {
    const addr = Buffer.from(address.replace(/^0x/, "").toLowerCase(), "hex");
    if (addr.length !== 20) return [];
    const out: number[] = [];
    const through = this.to;
    for (const s of this.segs) {
      if (s.to > through) break;
      for (const b of s.find(addr)) out.push(b);
    }
    return out;
  }
}
