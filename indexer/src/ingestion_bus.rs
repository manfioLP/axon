// TODO: implement
//
// A set of Tokio MPSC channels through which all decoded events flow. One
// channel per downstream consumer (DB writer, fan-out publisher) so backpressure
// on one consumer doesn't stall the other. This is the v2 extension point.
