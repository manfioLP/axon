// TODO: implement
//
// Runs at cold start and after recovery. Chews through historical block ranges
// in parallel batches via `eth_getLogs`. Streams results into the event decoder
// using the same downstream path as the live follower.
