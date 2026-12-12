import { createServer, type Server } from "node:http";
import type { Rpc } from "./rpc.ts";
import type { Store } from "./store.ts";
import { addressIn, type Progress } from "./sync.ts";

/**
 * The door: it speaks JSON-RPC like a node, so anything that talks to a node can be pointed here with no change.
 * Everything goes straight through to the node, but one ask:
 *
 *   eth_getLogs with an address in one of the indexed places (topics 1 to 3) — "every Transfer to this wallet"
 *
 * A node answers that by reading every block in the range, and refuses a long range. Here the index says which
 * blocks name that address, and the node is asked for those blocks only: the whole chain in about a second, any
 * range. Two addresses in the filter: only the blocks that name both. The answer is the node's own logs, so it
 * is exactly what the node would have said; the index only says where to look.
 *
 * Also:  iw_blocks(address)  → the blocks that name it        GET /status  → how far the index has got
 */
const PIECE = 500; // the longest run of blocks asked of the node at once
const BATCH = 40; // asks in one request
const AT_ONCE = 6; // requests at once
const LIMIT = Number(process.env.MAX_ANSWER_MB || 256) * 1e6; // the longest answer sent; past it the caller is told to ask for less

type Filter = { fromBlock?: string; toBlock?: string; blockHash?: string; address?: unknown; topics?: unknown[] };

export function serve(store: Store, rpc: Rpc, port: number, host: string, progress: () => Progress): Server {
  let head = { n: 0, at: 0 };
  const newest = async () => {
    if (Date.now() - head.at > 2000) head = { n: Number(await rpc.call("eth_blockNumber", [], false)), at: Date.now() };
    return head.n;
  };

  /** The logs in pieces, in block order (a busy address has more than fits in one piece of text). */
  async function logs(f: Filter): Promise<string[][] | null> {
    if (!f || f.blockHash) return null;
    const who = (f.topics ?? []).slice(1).map(addressIn).filter((a): a is string => !!a);
    if (!who.length) return null;
    const top = await newest();
    const num = (tag: string | undefined) => (tag === undefined || tag === "latest" || tag === "pending" || tag === "safe" || tag === "finalized" ? top : tag === "earliest" ? 0 : Number(tag));
    const from = Math.max(num(f.fromBlock), 0), to = Math.min(num(f.toBlock), top);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return null;
    const through = store.to;
    if (from < store.start) return null; // before where this index begins: the node's to answer
    // the blocks that name every address in the filter
    let blocks = store.blocks(who[0]);
    for (const a of who.slice(1)) {
      const also = new Set(store.blocks(a));
      blocks = blocks.filter(b => also.has(b));
    }
    const ranges: [number, number][] = [];
    for (const b of blocks) {
      if (b < from || b > to) continue;
      const last = ranges[ranges.length - 1];
      if (last && b === last[1] + 1 && b - last[0] < PIECE) last[1] = b;
      else ranges.push([b, b]);
    }
    // the newest stretch, not in the index yet: the node reads it block by block, as it would have
    for (let a = Math.max(from, through + 1); a <= to; a += PIECE) ranges.push([a, Math.min(a + PIECE - 1, to)]);
    const ask = ([a, b]: [number, number]) => ({ method: "eth_getLogs", params: [{ ...f, fromBlock: `0x${a.toString(16)}`, toBlock: `0x${b.toString(16)}` }] });
    // a node also caps how many logs one answer holds (reth: 10,000). A run of blocks it refuses is cut in half
    // and asked again, down to one block: there the node's refusal is the answer.
    const split = async ([a, b]: [number, number]): Promise<unknown[]> => {
      try {
        return (await rpc.batch([ask([a, b])]))[0];
      } catch (e) {
        if (a === b) throw e;
        const mid = (a + b) >> 1;
        return [...(await split([a, mid])), ...(await split([mid + 1, b]))];
      }
    };
    // kept as text, one piece for each run of blocks, never as one list: a busy address's logs over a long range
    // are more than one text can hold, and as objects they are three times the size
    const out: string[][] = new Array(Math.ceil(ranges.length / BATCH));
    let at = 0, size = 0;
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        while (at < out.length && size <= LIMIT) {
          const i = at++;
          const group = ranges.slice(i * BATCH, (i + 1) * BATCH);
          const got: unknown[][] = await rpc.batch(group.map(ask)).catch(() => Promise.all(group.map(split)));
          out[i] = got.filter(l => l.length).map(l => JSON.stringify(l).slice(1, -1));
          for (const t of out[i]) size += t.length;
        }
      }),
    );
    // too long to send: said before a byte is sent, as a node says it, so the caller can ask for fewer blocks
    if (size > LIMIT) throw Object.assign(new Error("too big"), { rpc: { code: -32005, message: `the answer is over ${LIMIT / 1e6} MB: ask for fewer blocks` } });
    return out;
  }

  async function one(q: any): Promise<any | null> {
    try {
      if (q?.method === "eth_getLogs") {
        const r = await logs(q.params?.[0]);
        if (r) return { id: q.id, pieces: r };
      }
      if (q?.method === "iw_blocks") return { jsonrpc: "2.0", id: q.id, result: store.blocks(String(q.params?.[0] ?? "")) };
    } catch (e: any) {
      return { jsonrpc: "2.0", id: q.id, error: e?.rpc ?? { code: -32000, message: String(e?.message || e).slice(0, 200) } };
    }
    return null; // the node's to answer
  }

  const server = createServer(async (req, res) => {
    const send = (code: number, body: unknown) => {
      // made into text first: if that fails (an answer too big to hold), nothing has been sent yet
      const text = typeof body === "string" ? body : JSON.stringify(body);
      res.writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" });
      res.end(text);
    };
    try {
      if (req.method === "OPTIONS") return send(204, "");
      if (req.method === "GET") {
        const p = progress();
        return send(200, { indexedTo: store.to, from: store.start, head: p.head, behind: Math.max(0, p.head - store.to), blocksPerSecond: p.rate, files: store.files, nodes: rpc.urls.length });
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const list: any[] = Array.isArray(body) ? body : [body];
      const mine = await Promise.all(list.map(one));
      const rest = list.filter((_, i) => !mine[i]);
      const theirs: any[] = rest.length ? [await rpc.post(Array.isArray(body) ? rest : rest[0])].flat() : [];
      const by = new Map(theirs.map(x => [x?.id, x]));
      const answers = list.map((q, i) => mine[i] ?? by.get(q.id) ?? { jsonrpc: "2.0", id: q.id, error: { code: -32000, message: "the node gave no answer" } });
      // written a piece at a time: every log an exchange's wallet was ever named in is too long for one text
      res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" });
      // no faster than the caller reads: a write the socket can't take yet is waited for
      const write = async (s: string) => {
        if (res.write(s)) return;
        await new Promise<void>(done => {
          const go = () => (res.off("drain", go), res.off("close", go), done());
          res.on("drain", go).on("close", go);
        });
      };
      if (Array.isArray(body)) await write("[");
      for (const [i, a] of answers.entries()) {
        if (i) await write(",");
        if (!a.pieces) {
          await write(JSON.stringify(a));
          continue;
        }
        await write(`{"jsonrpc":"2.0","id":${JSON.stringify(a.id ?? null)},"result":[`);
        let any = false;
        for (const group of a.pieces as string[][])
          for (const t of group ?? []) {
            await write((any ? "," : "") + t);
            any = true;
          }
        await write("]}");
      }
      res.end(Array.isArray(body) ? "]" : "");
    } catch (e: any) {
      console.error("an ask failed:", String(e?.message || e).slice(0, 300));
      if (res.headersSent) return void res.destroy();
      send(502, { jsonrpc: "2.0", id: null, error: { code: -32000, message: String(e?.message || e).slice(0, 200) } });
    }
  });
  // a caller keeps its connection open between asks: closing it after Node's 5 idle seconds drops the next ask
  // on the floor ("other side closed"). And a whole-history ask may take longer than Node's limits allow.
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  server.requestTimeout = 0;
  return server.listen(port, host);
}
