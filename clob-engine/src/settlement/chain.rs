//! A small Ink client: reads through JSON-RPC, and sends transactions signed with the engine's key.

use super::contract::{explain_revert, Multicall3, MULTICALL3};
use alloy_primitives::{keccak256, Address, Signature, B256, U256};
use alloy_rlp::Encodable;
use alloy_sol_types::SolCall;
use k256::ecdsa::SigningKey;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::time::sleep;

/// Far more than any of the engine's transactions needs.
const MAX_GAS: u64 = 3_000_000;
/// Ink's nodes don't pass on transactions that tip less than this, in wei per gas.
const MIN_TIP: u128 = 1_000_000;
/// Blocks come every second.
const LOOK_FOR_RECEIPT_EVERY: Duration = Duration::from_millis(250);

pub struct Chain {
    http: reqwest::Client,
    rpc_url: String,
    chain_id: u64,
    key: SigningKey,
    pub address: Address,
    /// The next unused nonce as far as we know. Guards against a node that lags behind.
    next_nonce: AtomicU64,
}

/// A transaction in a block, with the events it emitted.
pub struct Receipt {
    pub hash: B256,
    /// Each event's contract, topics and data.
    pub logs: Vec<(Address, Vec<B256>, Vec<u8>)>,
}

#[derive(Debug)]
pub enum RpcError {
    /// The node answered and said no. Carries the contract's revert data if there is any.
    Refused { message: String, revert: Option<Vec<u8>> },
    /// No usable answer: timeout, rate limit, connection problem.
    Unreachable(String),
}

impl RpcError {
    fn explain(self) -> String {
        match self {
            RpcError::Refused { revert: Some(data), .. } => explain_revert(&data),
            RpcError::Refused { message, .. } => message,
            RpcError::Unreachable(message) => format!("Ink is not reachable: {message}"),
        }
    }
}

impl Chain {
    pub fn new(rpc_url: String, chain_id: u64, private_key: &str) -> Result<Self, String> {
        let bytes = hex::decode(private_key.trim().trim_start_matches("0x")).map_err(|_| "The private key is not hex")?;
        let key = SigningKey::from_slice(&bytes).map_err(|_| "The private key is not valid")?;
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Self {
            http,
            rpc_url,
            chain_id,
            address: Address::from_private_key(&key),
            key,
            next_nonce: AtomicU64::new(0),
        })
    }

    async fn post(&self, body: Value) -> Result<Value, RpcError> {
        // The URL may hold a private API key, so keep it out of error messages
        let unreachable = |e: reqwest::Error| RpcError::Unreachable(e.without_url().to_string());
        let response = self.http.post(&self.rpc_url).json(&body).send().await.map_err(unreachable)?;
        if !response.status().is_success() {
            return Err(RpcError::Unreachable(format!("HTTP {}", response.status())));
        }
        response.json().await.map_err(unreachable)
    }

    fn unwrap_answer(answer: &Value) -> Result<Value, RpcError> {
        if let Some(error) = answer.get("error") {
            let data = error["data"].as_str().and_then(|s| hex::decode(s.trim_start_matches("0x")).ok());
            return Err(RpcError::Refused {
                message: error["message"].as_str().unwrap_or("unknown error").to_string(),
                revert: data.filter(|d| d.len() >= 4),
            });
        }
        match answer.get("result") {
            Some(result) => Ok(result.clone()),
            None => Err(RpcError::Unreachable("the answer was empty".to_string())),
        }
    }

    pub async fn rpc(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        let answer = self.post(json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params })).await?;
        Self::unwrap_answer(&answer)
    }

    pub async fn chain_id(&self) -> Result<u64, String> {
        self.rpc("eth_chainId", json!([])).await.map(|v| hex_u64(&v)).map_err(RpcError::explain)
    }

    pub async fn read<C: SolCall>(&self, to: Address, call: C) -> Result<C::Return, String> {
        let params = json!([{ "to": to, "data": hex_data(&call.abi_encode()) }, "latest"]);
        let result = self.rpc("eth_call", params).await.map_err(RpcError::explain)?;
        C::abi_decode_returns(&bytes_of(&result)).map_err(|e| format!("Unexpected answer from {to}: {e}"))
    }

    /// Runs many reads in one request. A read that fails gives None.
    pub async fn read_many(&self, calls: Vec<(Address, Vec<u8>)>) -> Result<Vec<Option<Vec<u8>>>, String> {
        let calls = calls
            .into_iter()
            .map(|(target, data)| Multicall3::Call3 { target, allowFailure: true, callData: data.into() })
            .collect();
        let results = self.read(MULTICALL3, Multicall3::aggregate3Call { calls }).await?;
        Ok(results.into_iter().map(|r| r.success.then(|| r.returnData.to_vec())).collect())
    }

    /// Sends a transaction and waits until it is in a block. On an error, nothing changed on-chain.
    ///
    /// Must not run twice at the same time: the settlement worker sends one transaction after another.
    pub async fn send(&self, to: Address, data: &[u8]) -> Result<Receipt, String> {
        let (gas, gas_price, mut tip, nonce) = self.prepare(to, data).await?;
        let mut max_fee = gas_price * 2 + tip;
        let mut attempts: Vec<B256> = Vec::new();
        let mut accepted = false;

        loop {
            // Every attempt uses the same nonce, so at most one of them can ever get into a block
            let (hash, raw) = self.sign(nonce, gas, tip, max_fee, to, data);
            attempts.push(hash);
            match self.rpc("eth_sendRawTransaction", json!([hex_data(&raw)])).await {
                Ok(_) => accepted = true,
                Err(RpcError::Refused { message, .. }) if !accepted && !message.contains("already known") => {
                    // It never got out. Unless an earlier attempt did without us hearing back.
                    if self.find_receipt(&attempts).await.is_none() {
                        return Err(if message.contains("insufficient funds") {
                            format!("The engine's wallet {} has no ETH left to pay for gas", self.address)
                        } else {
                            format!("Ink did not accept the transaction: {message}")
                        });
                    }
                }
                Err(_) => {} // It may or may not have arrived, so look for the receipt and send it again
            }

            for _ in 0..60 {
                sleep(LOOK_FOR_RECEIPT_EVERY).await;
                let Some((hash, receipt)) = self.find_receipt(&attempts).await else { continue };
                self.next_nonce.store(nonce + 1, Ordering::Relaxed);
                if receipt["status"] == "0x1" {
                    return Ok(Receipt { hash, logs: logs_of(&receipt) });
                }
                // The state changed between the check and the block. Ask the contract again to learn why.
                return Err(match self.estimate_gas(to, data).await {
                    Err(e) => e.explain(),
                    Ok(_) => "The transaction failed. The price may have moved in the meantime".to_string(),
                });
            }
            // Not in a block after 15 seconds: offer more. A node only replaces a transaction if both are higher
            tip = tip * 3 / 2;
            max_fee = max_fee * 3 / 2;
        }
    }

    /// Asks the contract whether it would accept this, and collects what a transaction needs.
    async fn prepare(&self, to: Address, data: &[u8]) -> Result<(u64, u128, u128, u64), String> {
        let mut last_problem = String::new();
        for attempt in 0..10 {
            if attempt > 0 {
                sleep(Duration::from_millis(500 * attempt)).await;
            }
            let (gas, gas_price, tip, nonce) = tokio::join!(
                self.estimate_gas(to, data),
                self.rpc("eth_gasPrice", json!([])),
                self.rpc("eth_maxPriorityFeePerGas", json!([])),
                self.rpc("eth_getTransactionCount", json!([self.address, "latest"])),
            );
            let gas = match gas {
                Ok(gas) => gas,
                Err(RpcError::Unreachable(e)) => { last_problem = e; continue }
                Err(refused) => return Err(refused.explain()),
            };
            if let (Ok(gas_price), Ok(nonce)) = (gas_price, nonce) {
                let tip = tip.map_or(0, |v| u128::from(hex_u64(&v))).max(MIN_TIP);
                let nonce = hex_u64(&nonce).max(self.next_nonce.load(Ordering::Relaxed));
                let gas_limit = (gas + gas / 4 + 20_000).min(MAX_GAS);
                return Ok((gas_limit, u128::from(hex_u64(&gas_price)).max(1), tip, nonce));
            }
        }
        Err(format!("Ink is not reachable: {last_problem}"))
    }

    /// Asks whether the contract would accept this now, without sending anything.
    pub async fn try_out(&self, to: Address, data: &[u8]) -> Result<(), String> {
        self.estimate_gas(to, data).await.map(|_| ()).map_err(RpcError::explain)
    }

    async fn estimate_gas(&self, to: Address, data: &[u8]) -> Result<u64, RpcError> {
        let params = json!([{ "from": self.address, "to": to, "data": hex_data(data) }]);
        self.rpc("eth_estimateGas", params).await.map(|v| hex_u64(&v))
    }

    /// The first of these transactions that made it into a block, and its receipt.
    async fn find_receipt(&self, hashes: &[B256]) -> Option<(B256, Value)> {
        for hash in hashes {
            if let Ok(receipt) = self.rpc("eth_getTransactionReceipt", json!([hash])).await {
                if receipt.is_object() {
                    return Some((*hash, receipt));
                }
            }
        }
        None
    }

    /// Signs an EIP-1559 transaction. Returns its hash and its raw bytes.
    fn sign(&self, nonce: u64, gas: u64, tip: u128, max_fee: u128, to: Address, data: &[u8]) -> (B256, Vec<u8>) {
        let (value, access_list) = (U256::ZERO, Vec::<U256>::new());
        let mut fields: Vec<&dyn Encodable> =
            vec![&self.chain_id, &nonce, &tip, &max_fee, &gas, &to, &value, &data, &access_list];

        let unsigned = typed_transaction(&fields);
        let (signature, recovery_id) = self
            .key
            .sign_prehash_recoverable(keccak256(&unsigned).as_slice())
            .expect("signing a 32-byte hash cannot fail");
        let signature = Signature::from((signature, recovery_id));
        let (parity, r, s) = (signature.v(), signature.r(), signature.s());
        fields.extend([&parity as &dyn Encodable, &r, &s]);

        let raw = typed_transaction(&fields);
        (keccak256(&raw), raw)
    }
}

fn typed_transaction(fields: &[&dyn Encodable]) -> Vec<u8> {
    let mut out = vec![2]; // EIP-1559
    alloy_rlp::encode_list::<&dyn Encodable, dyn Encodable>(fields, &mut out);
    out
}

fn hex_data(bytes: &[u8]) -> String {
    format!("0x{}", hex::encode(bytes))
}

fn bytes_of(value: &Value) -> Vec<u8> {
    value.as_str().and_then(|s| hex::decode(s.trim_start_matches("0x")).ok()).unwrap_or_default()
}

fn logs_of(receipt: &Value) -> Vec<(Address, Vec<B256>, Vec<u8>)> {
    let logs = receipt["logs"].as_array().map(Vec::as_slice).unwrap_or_default();
    logs.iter()
        .filter_map(|log| {
            let address = log["address"].as_str()?.parse().ok()?;
            let topics = log["topics"].as_array()?.iter().filter_map(|t| t.as_str()?.parse().ok()).collect();
            Some((address, topics, bytes_of(&log["data"])))
        })
        .collect()
}

fn hex_u64(value: &Value) -> u64 {
    value.as_str().and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::super::contract::{vectors, Vault};
    use super::*;

    /// The same transaction as in scripts/signing_vectors.mjs, where viem signs it.
    #[test]
    fn transactions_match_viem() {
        let chain = Chain::new("http://localhost".to_string(), 763_373, vectors::PRIVATE_KEY).unwrap();
        assert_eq!(chain.address, vectors::TRADER);

        let data = Vault::liquidatePositionCall { positionId: U256::from(7), signedReport: vec![0x12, 0x34].into() }.abi_encode();
        let (hash, raw) = chain.sign(5, 300_000, 1_000_000, 200_000_000, vectors::VAULT, &data);
        assert_eq!(hex_data(&raw), "0x02f8f2830ba5ed05830f4240840bebc200830493e0945fbdb2315678afecb367f032d93f642f64180aa380b884ad90f1d70000000000000000000000000000000000000000000000000000000000000007000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000021234000000000000000000000000000000000000000000000000000000000000c080a052935de140b2a64789a20b6987e59ae84887cff9b19b0f8bfddd28807f7698f2a00755d44abd5d076fbaa49b4bbaa0cf47f8e60cdd46bc7d2aff945fdf3b9c6af2");
        assert_eq!(hex_data(hash.as_slice()), "0x651609dda8138b89e746ccafacc8894dec0a2f2b14bcd9938fb808c92152ebbe");
    }

    #[test]
    fn a_bad_key_is_refused() {
        assert!(Chain::new(String::new(), 763_373, "0x1234").is_err());
        assert!(Chain::new(String::new(), 763_373, "not hex").is_err());
    }
}
