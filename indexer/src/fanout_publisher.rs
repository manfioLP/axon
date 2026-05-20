// TODO: implement
//
// Consumes from the ingestion bus in parallel with the DB writer. Publishes
// serialized event messages to Redis pub/sub channels keyed by event
// characteristics so the WebSocket API can subscribe per client.
