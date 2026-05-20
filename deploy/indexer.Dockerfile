# syntax=docker/dockerfile:1.7

FROM rust:1.75-bookworm AS builder
WORKDIR /build

# Cache deps separately from sources.
COPY Cargo.toml Cargo.lock* ./
COPY rust-toolchain.toml ./
COPY indexer/Cargo.toml indexer/Cargo.toml
RUN mkdir -p indexer/src && echo "fn main() {}" > indexer/src/main.rs && echo "" > indexer/src/lib.rs
RUN cargo build --release -p axon-explorer-indexer || true

# Build with real sources.
COPY indexer ./indexer
RUN cargo build --release -p axon-explorer-indexer

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=builder /build/target/release/axon-explorer-indexer /usr/local/bin/axon-explorer-indexer
ENV LOG_LEVEL=info
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/axon-explorer-indexer"]
