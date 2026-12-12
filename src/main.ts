import { serve } from "./proxy.ts";
import { Rpc } from "./rpc.ts";
import { Store } from "./store.ts";
import { type Progress, sync } from "./sync.ts";

/**
 *   RPC_URL=http://127.0.0.1:8545 npm start
 *
 * RPC_URL       your node. Several, with commas, share the walk; the first answers everything else.
 * DATA          where the index is kept (./data)
 * HISTORY_PORT, HISTORY_HOST   where it listens (4300, 127.0.0.1)
 * WORKERS       blocks read at once during the walk (16)
 * START_BLOCK   begin here and not at block 0 (an index of recent history only: asks before it go to the node)
 * MAX_ANSWER_MB the longest answer sent (256); a longer one is refused: "ask for fewer blocks"
 */
const env = process.env;
const rpc = new Rpc((env.RPC_URL ?? "").split(",").map(s => s.trim()).filter(Boolean));
const store = new Store(env.DATA || "./data", Number(env.START_BLOCK || 0));
const port = Number(env.HISTORY_PORT || 4300), host = env.HISTORY_HOST || "127.0.0.1";
let last: Progress = { to: store.to, head: 0, rate: 0, files: store.files };
let said = 0;
const stop = { now: false };
serve(store, rpc, port, host, () => last);
console.log(`iw-history: http://${host}:${port} in front of ${rpc.urls.length} node${rpc.urls.length > 1 ? "s" : ""}; indexed to block ${store.to}`);
for (const s of ["SIGINT", "SIGTERM"] as const)
  process.on(s, () => {
    stop.now = true;
    setTimeout(() => process.exit(0), 300);
  });
await sync(store, rpc, Number(env.WORKERS || 16), p => {
  last = p;
  if (Date.now() - said < 30_000) return;
  said = Date.now();
  const left = p.rate ? Math.round((p.head - p.to) / p.rate / 60) : 0;
  console.log(p.rate ? `block ${p.to} of ${p.head}, ${p.rate} blocks a second, about ${left > 90 ? `${Math.round(left / 60)} hours` : `${left} minutes`} to go, ${p.files} files` : `up to date at block ${p.to}`);
}, stop);
