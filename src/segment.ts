import { closeSync, openSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";

/**
 * One file of the index: for a run of blocks (from..to), every address seen in them and the blocks it was seen in.
 * Written once, never changed.
 *
 *   head   24 bytes: "IWH1", from (u32), to (u32), how many addresses (u32), where the table starts (u64)
 *   lists  for each address, its blocks: the first as (block - from), then each as the step from the one before,
 *          as varints (a busy address costs about a byte a block)
 *   table  for each address, in address order, 30 bytes: the address (20), where its list starts (u48), its
 *          length in bytes (u32). In order, so one address is found by halving: ~25 small reads.
 *
 * All little-endian.
 */
const MAGIC = 0x31485749;
const HEAD = 24;
const ROW = 30;

export function encode(blocks: number[], from: number): Buffer {
  const out = Buffer.allocUnsafe(blocks.length * 5);
  let n = 0, prev = from;
  for (const b of blocks) {
    let v = b - prev;
    prev = b;
    while (v >= 0x80) {
      out[n++] = (v & 0x7f) | 0x80;
      v >>>= 7;
    }
    out[n++] = v;
  }
  return out.subarray(0, n);
}

export function decode(buf: Buffer, from: number): number[] {
  const out: number[] = [];
  let prev = from, v = 0, shift = 0;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    v |= (b & 0x7f) << shift;
    if (b & 0x80) shift += 7;
    else {
      prev += v;
      out.push(prev);
      v = 0;
      shift = 0;
    }
  }
  return out;
}

/** Bytes gathered a megabyte at a time before they go to disk. */
class Out {
  private buf = Buffer.allocUnsafe(1 << 20);
  private n = 0;
  private fd: number;
  private pos: number;
  constructor(fd: number, pos: number) {
    this.fd = fd;
    this.pos = pos;
  }
  get at() {
    return this.pos + this.n;
  }
  write(b: Buffer) {
    if (b.length > this.buf.length - this.n) this.flush();
    if (b.length >= this.buf.length) {
      writeSync(this.fd, b, 0, b.length, this.pos);
      this.pos += b.length;
      return;
    }
    b.copy(this.buf, this.n);
    this.n += b.length;
  }
  flush() {
    if (!this.n) return;
    writeSync(this.fd, this.buf, 0, this.n, this.pos);
    this.pos += this.n;
    this.n = 0;
  }
}

/** Writes a segment. `add` must be called in address order. The file appears under its name only when whole. */
export class Writer {
  private fd: number;
  private tfd: number;
  private lists: Out;
  private table: Out;
  private count = 0;
  private path: string;
  private from: number;
  private to: number;
  constructor(path: string, from: number, to: number) {
    this.path = path;
    this.from = from;
    this.to = to;
    this.fd = openSync(path + ".tmp", "w+");
    this.tfd = openSync(path + ".tbl", "w+");
    this.lists = new Out(this.fd, HEAD);
    this.table = new Out(this.tfd, 0);
  }
  add(addr: Buffer, blocks: number[]) {
    this.addRaw(addr, encode(blocks, this.from));
  }
  addRaw(addr: Buffer, list: Buffer) {
    const row = Buffer.allocUnsafe(ROW);
    addr.copy(row, 0, 0, 20);
    row.writeUIntLE(this.lists.at - HEAD, 20, 6);
    row.writeUInt32LE(list.length, 26);
    this.lists.write(list);
    this.table.write(row);
    this.count++;
  }
  close() {
    this.lists.flush();
    this.table.flush();
    const tableOff = this.lists.at;
    // the table, kept apart while the lists were written, goes after them
    const chunk = Buffer.allocUnsafe(1 << 20);
    let rpos = 0, wpos = tableOff;
    for (;;) {
      const n = readSync(this.tfd, chunk, 0, chunk.length, rpos);
      if (!n) break;
      writeSync(this.fd, chunk, 0, n, wpos);
      rpos += n;
      wpos += n;
    }
    const head = Buffer.alloc(HEAD);
    head.writeUInt32LE(MAGIC, 0);
    head.writeUInt32LE(this.from, 4);
    head.writeUInt32LE(this.to, 8);
    head.writeUInt32LE(this.count, 12);
    head.writeBigUInt64LE(BigInt(tableOff), 16);
    writeSync(this.fd, head, 0, HEAD, 0);
    closeSync(this.fd);
    closeSync(this.tfd);
    unlinkSync(this.path + ".tbl");
    renameSync(this.path + ".tmp", this.path);
  }
}

export class Segment {
  readonly path: string;
  readonly from: number;
  readonly to: number;
  readonly count: number;
  private fd: number;
  private tableOff: number;
  constructor(path: string) {
    this.path = path;
    this.fd = openSync(path, "r");
    const head = Buffer.alloc(HEAD);
    readSync(this.fd, head, 0, HEAD, 0);
    if (head.readUInt32LE(0) !== MAGIC) throw new Error(`${path}: not an index file`);
    this.from = head.readUInt32LE(4);
    this.to = head.readUInt32LE(8);
    this.count = head.readUInt32LE(12);
    this.tableOff = Number(head.readBigUInt64LE(16));
  }
  close() {
    closeSync(this.fd);
  }
  private read(pos: number, len: number): Buffer {
    const b = Buffer.allocUnsafe(len);
    readSync(this.fd, b, 0, len, pos);
    return b;
  }
  /** The blocks this address was seen in, or none. */
  find(addr: Buffer): number[] {
    let lo = 0, hi = this.count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const row = this.read(this.tableOff + mid * ROW, ROW);
      const c = row.compare(addr, 0, 20, 0, 20);
      if (c === 0) return decode(this.read(HEAD + row.readUIntLE(20, 6), row.readUInt32LE(26)), this.from);
      if (c < 0) lo = mid + 1;
      else hi = mid - 1;
    }
    return [];
  }
  /** Every address and its list as written, in address order (for a merge: read front to back, little memory). */
  *rows(): Generator<{ addr: Buffer; list: Buffer }> {
    const STEP = 8192;
    for (let i = 0; i < this.count; i += STEP) {
      const n = Math.min(STEP, this.count - i);
      const table = this.read(this.tableOff + i * ROW, n * ROW);
      const first = table.readUIntLE(20, 6);
      const last = table.readUIntLE((n - 1) * ROW + 20, 6) + table.readUInt32LE((n - 1) * ROW + 26);
      const lists = this.read(HEAD + first, last - first);
      for (let k = 0; k < n; k++) {
        const off = table.readUIntLE(k * ROW + 20, 6) - first;
        yield { addr: table.subarray(k * ROW, k * ROW + 20), list: lists.subarray(off, off + table.readUInt32LE(k * ROW + 26)) };
      }
    }
  }
}

/** Many segments, one after another in block order with no gap, made into one. Read and written front to back. */
export function merge(inputs: Segment[], path: string): void {
  const from = inputs[0].from, to = inputs[inputs.length - 1].to;
  const w = new Writer(path, from, to);
  const its = inputs.map(s => s.rows());
  const cur = its.map(it => it.next());
  for (;;) {
    let min: Buffer | null = null;
    for (const c of cur) if (!c.done && (!min || c.value.addr.compare(min) < 0)) min = c.value.addr;
    if (!min) break;
    const addr = Buffer.from(min);
    const blocks: number[] = [];
    for (let i = 0; i < cur.length; i++) {
      const c = cur[i];
      if (c.done || c.value.addr.compare(addr) !== 0) continue;
      for (const b of decode(c.value.list, inputs[i].from)) blocks.push(b);
      cur[i] = its[i].next();
    }
    w.add(addr, blocks);
  }
  w.close();
}
