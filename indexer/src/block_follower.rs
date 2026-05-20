// TODO: implement
//
// Subscribes to `newHeads` on a WebSocket RPC. Detects reorgs against the local
// chain tip, fetches logs via `eth_getLogs` on clean append, emits rewind events
// on divergence. Owns the source of truth for canonical chain tip. See
// `docs/ARCHITECTURE.md` §2.1.
