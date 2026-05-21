//! One-shot seed for the contracts table.
//!
//! Runs at startup *if and only if* the contracts table is empty. Inserts
//! minimal ABIs for a handful of well-known mainnet contracts so the demo
//! shows decoded events from the first block, not "(undecoded)" for every
//! row until someone manually verifies a contract.
//!
//! Deliberate deviation from the original "no seed contracts" decision —
//! documented in `SCAFFOLD_NOTES.md`. The set is intentionally small. A full
//! verified-contracts directory will come via the contract-verification flow
//! (see `docs/SPECS.md` §2.3) in a later prompt; this is just enough to make
//! the live stream interesting on day one.

use alloy::primitives::Address;
use anyhow::{Context, Result};
use serde_json::Value;
use sqlx::PgPool;
use tracing::info;

pub async fn seed_well_known_contracts(pool: &PgPool, chain_id: u64) -> Result<()> {
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM contracts")
        .fetch_one(pool)
        .await
        .context("counting contracts")?;
    if count > 0 {
        return Ok(());
    }

    info!("contracts table is empty — seeding well-known mainnet ABIs");
    let seeds: &[(&str, &str, Value)] = &[
        (
            "USDC",
            "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
            erc20_abi(),
        ),
        (
            "WETH",
            "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
            weth_abi(),
        ),
        (
            "Uniswap V2 Router",
            "0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D",
            uniswap_v2_router_neighborhood_abi(),
        ),
        (
            "Uniswap V3 Router",
            "0xE592427A0AEce92De3Edee1F18E0157C05861564",
            uniswap_v3_router_neighborhood_abi(),
        ),
    ];

    for (name, addr_hex, abi) in seeds {
        let address: Address = addr_hex
            .parse()
            .with_context(|| format!("parsing {addr_hex}"))?;
        sqlx::query(
            r#"
            INSERT INTO contracts (chain_id, address, abi, verified_at)
            VALUES ($1, $2, $3, now())
            ON CONFLICT (chain_id, address) DO NOTHING
            "#,
        )
        .bind(chain_id as i32)
        .bind(address.as_slice())
        .bind(abi)
        .execute(pool)
        .await
        .with_context(|| format!("seeding {name}"))?;
        info!(name, address = %addr_hex, "seeded ABI");
    }
    Ok(())
}

fn erc20_abi() -> Value {
    serde_json::json!([
        {
            "anonymous": false,
            "inputs": [
                {"indexed": true, "name": "from", "type": "address"},
                {"indexed": true, "name": "to", "type": "address"},
                {"indexed": false, "name": "value", "type": "uint256"}
            ],
            "name": "Transfer",
            "type": "event"
        },
        {
            "anonymous": false,
            "inputs": [
                {"indexed": true, "name": "owner", "type": "address"},
                {"indexed": true, "name": "spender", "type": "address"},
                {"indexed": false, "name": "value", "type": "uint256"}
            ],
            "name": "Approval",
            "type": "event"
        }
    ])
}

fn weth_abi() -> Value {
    let mut events = erc20_abi();
    if let Value::Array(arr) = &mut events {
        arr.push(serde_json::json!({
            "anonymous": false,
            "inputs": [
                {"indexed": true, "name": "dst", "type": "address"},
                {"indexed": false, "name": "wad", "type": "uint256"}
            ],
            "name": "Deposit",
            "type": "event"
        }));
        arr.push(serde_json::json!({
            "anonymous": false,
            "inputs": [
                {"indexed": true, "name": "src", "type": "address"},
                {"indexed": false, "name": "wad", "type": "uint256"}
            ],
            "name": "Withdrawal",
            "type": "event"
        }));
    }
    events
}

/// Uniswap V2 Router doesn't emit events itself, but the calls it forwards
/// land in pair contracts that emit Swap/Sync/Mint/Burn. We store these on
/// the router address as a hint so that if a pair contract somehow reuses
/// the same selector hash (it does — these are widely-shared signatures) we
/// have a starting point. Pair-specific ABIs land via the verification flow.
fn uniswap_v2_router_neighborhood_abi() -> Value {
    serde_json::json!([
        {
            "anonymous": false,
            "inputs": [
                {"indexed": true, "name": "sender", "type": "address"},
                {"indexed": false, "name": "amount0In", "type": "uint256"},
                {"indexed": false, "name": "amount1In", "type": "uint256"},
                {"indexed": false, "name": "amount0Out", "type": "uint256"},
                {"indexed": false, "name": "amount1Out", "type": "uint256"},
                {"indexed": true, "name": "to", "type": "address"}
            ],
            "name": "Swap",
            "type": "event"
        },
        {
            "anonymous": false,
            "inputs": [
                {"indexed": false, "name": "reserve0", "type": "uint112"},
                {"indexed": false, "name": "reserve1", "type": "uint112"}
            ],
            "name": "Sync",
            "type": "event"
        }
    ])
}

fn uniswap_v3_router_neighborhood_abi() -> Value {
    serde_json::json!([
        {
            "anonymous": false,
            "inputs": [
                {"indexed": true, "name": "sender", "type": "address"},
                {"indexed": true, "name": "recipient", "type": "address"},
                {"indexed": false, "name": "amount0", "type": "int256"},
                {"indexed": false, "name": "amount1", "type": "int256"},
                {"indexed": false, "name": "sqrtPriceX96", "type": "uint160"},
                {"indexed": false, "name": "liquidity", "type": "uint128"},
                {"indexed": false, "name": "tick", "type": "int24"}
            ],
            "name": "Swap",
            "type": "event"
        }
    ])
}
