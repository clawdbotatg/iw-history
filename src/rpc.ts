/**
 * The nodes. One or many (RPC_URL, commas between): asks go round them in turn, so a walk of the whole chain is
 * shared out, and a node that fails an ask is passed over for the next. The FIRST is the one that answers what
 * this service doesn't speed up, so put the archive node first.
 */
export class Rpc {
  readonly urls: string[];
  private turn = 0;
  private id = 0;
  constructor(urls: string[]) {
    if (!urls.length) throw new Error("RPC_URL is needed: your node's address (several, with commas, to share the work)");
    this.urls = urls;
  }
  /** Send a body (one ask or a batch) to one node as it is. */
  async post(body: unknown, url = this.urls[0], timeout = 60_000): Promise<any> {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeout) });
    if (!r.ok) throw new Error(`the node answered HTTP ${r.status}`);
    return r.json();
  }
  /** One ask, of any node, tried on each in turn until one answers. A node's own error (a bad ask) is thrown. */
  async call(method: string, params: unknown[], spread = true): Promise<any> {
    let last: unknown;
    for (let i = 0; i < this.urls.length * 2; i++) {
      const url = spread ? this.urls[this.turn++ % this.urls.length] : this.urls[0];
      try {
        const j = await this.post({ jsonrpc: "2.0", id: ++this.id, method, params }, url);
        if (j.error) throw Object.assign(new Error(j.error.message), { rpc: j.error });
        if (j.result === null && spread) throw new Error("no answer"); // a pruned node has no old block: ask the next
        return j.result;
      } catch (e: any) {
        if (e.rpc && this.urls.length === 1) throw e;
        last = e;
      }
    }
    throw last;
  }
  /** Many asks in one request to the first node. Answers in the order asked; any error is thrown. */
  async batch(asks: { method: string; params: unknown[] }[]): Promise<any[]> {
    if (!asks.length) return [];
    const base = this.id;
    this.id += asks.length;
    const j: any[] = await this.post(asks.map((a, i) => ({ jsonrpc: "2.0", id: base + 1 + i, ...a })));
    if (!Array.isArray(j)) throw Object.assign(new Error((j as any)?.error?.message || "the node refused a batch"), { rpc: (j as any)?.error });
    const by = new Map(j.map(x => [x.id, x]));
    return asks.map((_, i) => {
      const x = by.get(base + 1 + i);
      if (!x || x.error) throw Object.assign(new Error(x?.error?.message || "no answer"), { rpc: x?.error });
      return x.result;
    });
  }
}
