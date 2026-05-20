// TODO: implement
//
// For each raw log: look up the contract's ABI, decode against the matching
// event, or fall back to a 4byte.directory lookup. Preserves undecoded events
// rather than dropping them. Produces typed `DecodedEvent` / `UndecodedEvent`.
