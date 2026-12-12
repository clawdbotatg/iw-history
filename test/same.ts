// NODE=http://your-node:8545 [PROXY=http://127.0.0.1:4300] node test/same.ts
//
// Is the proxy's answer the node's answer? Addresses are taken from real events in the indexed blocks. For each,
// "every event naming it" is asked of the node the slow way (the indexed range in pieces the node takes) and of
// the proxy in one ask. The two lists of logs must be the same, log for log. Then the times of both are said.
const NODE = process.env.NODE!, PROXY = process.env.PROXY || "http://127.0.0.1:4300";
const ask = async (url: string, method: string, params: unknown[]) => {
  const j: any = await (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
};
const hex = (n: number) => `0x${n.toString(16)}`;
const st: any = await (await fetch(PROXY)).json();
const from: number = st.from, to: number = st.indexedTo;
if (to < from) throw new Error("nothing indexed yet");
console.log(`indexed ${from} to ${to} (${to - from + 1} blocks), ${st.behind} behind the newest`);

// addresses out of real events: a busy block's first, middle and last address-looking fields, in a few blocks
const picks: { topics: (string | null)[]; what: string }[] = [];
for (const b of [from + 7, Math.floor((from + to) / 2), to - 3]) {
  const logs: any[] = await ask(NODE, "eth_getLogs", [{ fromBlock: hex(b), toBlock: hex(b) }]);
  const withAddr = logs.filter(l => l.topics.length >= 3 && /^0x0{24}(?!0{12})/.test(l.topics[2]));
  for (const l of [withAddr[0], withAddr[withAddr.length >> 1]].filter(Boolean)) {
    picks.push({ topics: [null, null, l.topics[2]], what: `anything to 0x${l.topics[2].slice(26)}` });
    picks.push({ topics: [l.topics[0], l.topics[1]], what: `one event from 0x${l.topics[1].slice(26, 34)}…` });
  }
}
let bad = 0, slow = 0, fast = 0;
const key = (l: any) => `${l.blockNumber}:${l.logIndex}:${l.address}:${l.topics.join(",")}:${l.data}`;
for (const p of picks) {
  if (!/^0x0{24}(?!0{12})/.test(String(p.topics[1] ?? p.topics[2]))) continue;
  let t = Date.now();
  const direct: any[] = [];
  // the node caps an answer's logs as well as its blocks: a piece it refuses is cut in half
  const piece = async (a: number, b: number): Promise<any[]> => ask(NODE, "eth_getLogs", [{ fromBlock: hex(a), toBlock: hex(b), topics: p.topics }]).catch(async e => (a === b ? Promise.reject(e) : [...(await piece(a, (a + b) >> 1)), ...(await piece(((a + b) >> 1) + 1, b))]));
  for (let a = from; a <= to; a += 1000) direct.push(...(await piece(a, Math.min(a + 999, to))));
  const ms1 = Date.now() - t;
  t = Date.now();
  // one ask for the whole range; if the proxy says the answer is too long to send, half the range, as a caller would
  const half = async (a: number, b: number): Promise<any[]> => ask(PROXY, "eth_getLogs", [{ fromBlock: hex(a), toBlock: hex(b), topics: p.topics }]).catch(async e => (a === b || !/ask for fewer blocks/.test(e.message) ? Promise.reject(e) : [...(await half(a, (a + b) >> 1)), ...(await half(((a + b) >> 1) + 1, b))]));
  const via: any[] = await half(from, to);
  const ms2 = Date.now() - t;
  slow += ms1;
  fast += ms2;
  const same = direct.length === via.length && direct.every((l, i) => key(l) === key(via[i]));
  if (!same) bad++;
  console.log(`${same ? "same" : "DIFFERENT"}  ${String(direct.length).padStart(6)} logs  node ${String(ms1).padStart(6)} ms  proxy ${String(ms2).padStart(5)} ms  ${p.what}`);
}
// and an ask it doesn't speed up goes through untouched
const [a, b] = await Promise.all([ask(NODE, "eth_getBlockByNumber", [hex(from), false]), ask(PROXY, "eth_getBlockByNumber", [hex(from), false])]);
if (a.hash !== b.hash) bad++;
console.log(a.hash === b.hash ? "same  a plain read passes through" : "DIFFERENT  a plain read");
console.log(bad ? `FAIL: ${bad} different` : `ok: all the same. The node took ${(slow / 1000).toFixed(1)} s in all, the proxy ${(fast / 1000).toFixed(1)} s (${Math.round(slow / Math.max(fast, 1))}x)`);
process.exit(bad ? 1 : 0);
