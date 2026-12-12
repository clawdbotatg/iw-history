# iw-history

An index by address for your own Ethereum node.

A node can tell you what is in a contract in a few milliseconds. It can't tell you "every event that ever named
this wallet" without reading the whole chain: about 40 minutes on an archive node, and most nodes refuse the ask
outright. Alchemy answers it in two seconds because it keeps an index by address. This is that index, for your
node. MIT.

Made for [Instant Wallet](https://github.com/clawdbotatg/instant-wallet), whose coin and position finders need a
wallet's whole history. Any wallet or tool can use it.

## How it works

1. It walks the chain once, asking your node for each block's receipts.
2. For each block it notes every address the block names: an address in an event's indexed fields (a Transfer's
   from and to, an Approval's owner and spender, and so on), and whoever sent each transaction.
3. It keeps one thing: **address → the blocks that name it**. A busy address costs about a byte a block.
4. It then follows new blocks.

## How you use it

It speaks JSON-RPC like a node. Point anything that talks to your node at it instead: nothing else changes.

    RPC_URL=http://127.0.0.1:8545 npm start        # listens on http://127.0.0.1:4300

Everything passes straight through to your node, but one ask:

    eth_getLogs with an address in topics 1, 2 or 3

For that, the index says which blocks name the address and the node is asked for those blocks only. Any range,
the whole chain, in about a second. The logs are the node's own, so the answer is exactly what the node would
have given: the index only says where to look. Two addresses in the filter: only the blocks that name both.

Also:

    iw_blocks(address)     the blocks that name it (a JSON-RPC method)
    GET /                  how far the index has got

Until the first walk is done, an ask that reaches before the index is answered from what is indexed so far, so
wait for `behind` to reach a few dozen blocks before trusting a whole-history search.

## Settings

| | |
|---|---|
| `RPC_URL` | your node. Several, with commas, share the walk. The first answers everything else: put the archive node first. |
| `DATA` | where the index is kept (`./data`) |
| `HISTORY_PORT`, `HISTORY_HOST` | where it listens (`4300`, `127.0.0.1`) |
| `WORKERS` | blocks read at once during the walk (`16`) |
| `START_BLOCK` | begin here, not at block 0: an index of recent history only. Asks from before it go to the node. |
| `MAX_ANSWER_MB` | the longest answer sent (`256`). A longer one is refused with "ask for fewer blocks", as a node would. |

Node 22.18 or newer. No packages to install.

## What your node needs

`eth_getBlockReceipts`, and the receipts of every block you want indexed (an archive node, or a full node that
keeps old receipts). reth, geth, Erigon and Nethermind all have the call.

## The files

`DATA` is a folder of `.iwh` files, each a run of blocks, written once and never changed. A thousand new blocks
make a small file; ten side by side are merged into one of 10,000, then 100,000, then a million. The whole chain
is a few dozen files. They hold nothing private and are the same for everyone on the same chain, so a finished
index can be copied to another machine or shared.

The newest 64 blocks are never in the index (a block can still be replaced there); the node is asked for that
stretch directly.

## Tests

    npm test                                         # the files, with no node
    NODE=http://your-node:8545 node test/same.ts     # the proxy's answers against the node's, log for log

## Not here yet

- Contracts a wallet called, and the storage it wrote, from traces: the same walk with a tracer.
- Other chains: it is one chain a copy. Run one for each node you have.
