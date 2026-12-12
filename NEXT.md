# Where this stands (2026-12-12)

Written so another machine can pick it up. Nothing here is secret.

## Done

- The index files, the walk, the store with its merges, the JSON-RPC proxy. `npm test` passes (no node needed).
- Walked 115,000 recent mainnet blocks from a reth archive node on the home network: about 430 blocks a second,
  about 7 KB of index a block.
- `test/same.ts`: "anything sent to one busy address" over those blocks came back the same as the node's own
  answer, log for log (176,144 logs): node 14 s, proxy 3 s.

- `test/same.ts` passes on every pick (11 asks over 116,000 blocks, the biggest 1,629,901 logs): node 188 s in
  all, proxy 36 s. An answer is kept as text, never as one list, and written no faster than the caller reads. One
  over `MAX_ANSWER_MB` (256) is refused before a byte is sent: "ask for fewer blocks".

## Next, in order

1. Done (was: a very busy address dropped the connection).
2. Run the whole chain on a machine with room: the index is likely 50 to 100 GB (measure it), about 17 hours.
   The node's own machine is the best place. `RPC_URL` takes several nodes with commas to share the walk; the
   first must be the archive node.
3. Shrink the files: the table costs 30 bytes for each address in each file, and most addresses are seen once.
4. Point iw-positions at it (`RPC_URL_1=http://127.0.0.1:4300`) and time a busy wallet: the history search that
   takes about 40 minutes against the node should take seconds.
5. Add it to Instant Wallet's `run-local.sh` beside iw-indexer and iw-positions, on only when a node is given.
6. Traces: contracts a wallet called and storage it wrote (the same walk, with a tracer). That is what finds
   positions that give no token back (an Aztec deposit, EigenLayer).

## iw-positions, the consumer (github.com/clawdbotatg/iw-positions)

- `test/score.ts` says how much of Zerion's dollars it finds, coin by coin. One wallet tested at 94%.
- The 91 wallets in its `test/wallets.json` have not been scored to the end: the history search was too slow,
  which is why this repo exists.
- The aim: 90% or more on those, then on fresh wallets from `test/pick.ts`, fixing the biggest misses each round.
