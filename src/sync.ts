import type { Rpc } from "./rpc.ts";
import { type Store, WINDOW } from "./store.ts";

/**
 * The walk: every block's receipts, once, and from them every address the block names:
 *   - an indexed field of an event that is an address (a Transfer's from and to, an Approval's owner and spender…)
 *   - whoever sent each transaction
 * Blocks go to the store a thousand at a time. It stops SAFE (64) blocks short of the newest, so a block that is
 * later replaced is never in the index; the proxy asks the node itself for that last stretch.
 */
export const SAFE = 64;

/** An indexed field that holds an address: 12 zero bytes, then 20 that don't start with six more zero bytes
 *  (that is a small number, a token id, not an address). The 40 hex characters, or null. */
export function addressIn(topic: unknown): string | null {
  if (typeof topic !== "string" || topic.length !== 66 || !topic.startsWith("0x000000000000000000000000")) return null;
  const a = topic.slice(26).toLowerCase();
  return a.startsWith("000000000000") ? null : a;
}

export type Progress = { to: number; head: number; rate: number; files: number };

export async function sync(store: Store, rpc: Rpc, workers: number, tell: (p: Progress) => void, stop: { now: boolean }): Promise<void> {
  let head = 0;
  while (!stop.now) {
    const from = store.to + 1, to = from + WINDOW - 1 - (from % WINDOW);
    if (to > head - SAFE) {
      head = Number(await rpc.call("eth_blockNumber", [], false).catch(() => head));
      if (to > head - SAFE) {
        tell({ to: store.to, head, rate: 0, files: store.files });
        await new Promise(r => setTimeout(r, 6000));
        continue;
      }
    }
    const t = Date.now();
    const seen = new Map<string, number[]>();
    const note = (a: string, n: number) => {
      const l = seen.get(a);
      if (!l) seen.set(a, [n]);
      else if (l[l.length - 1] !== n) l.push(n);
    };
    let at = from;
    await Promise.all(
      Array.from({ length: workers }, async () => {
        while (at <= to && !stop.now) {
          const n = at++;
          let receipts: any[] | undefined;
          for (let wait = 250; !receipts && !stop.now; wait = Math.min(wait * 2, 15_000)) {
            receipts = await rpc.call("eth_getBlockReceipts", [`0x${n.toString(16)}`]).catch(() => undefined);
            if (!receipts) await new Promise(r => setTimeout(r, wait));
          }
          for (const rc of receipts ?? []) {
            if (typeof rc.from === "string") note(rc.from.slice(2).toLowerCase(), n);
            for (const l of rc.logs ?? []) {
              for (let i = 1; i < l.topics.length; i++) {
                const a = addressIn(l.topics[i]);
                if (a) note(a, n);
              }
            }
          }
        }
      }),
    );
    if (stop.now) return;
    store.add(from, to, seen);
    tell({ to, head, rate: Math.round((WINDOW * 1000) / (Date.now() - t)), files: store.files });
  }
}
