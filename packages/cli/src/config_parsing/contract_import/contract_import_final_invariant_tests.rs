//! CI2: what the contract import API answers decides `envio init`'s next
//! step, and the body is read with an untagged enum, so the variant is
//! whichever shape matches first. Checked over every combination of the
//! three keys the API sends.

use super::*;
use crate::config_parsing::chain_helpers::NetworkWithExplorer;
use crate::sources::testing::mock_http;
use serde_json::{Value, json};
use tokio::net::TcpListener;

/// The answer `envio init` acts on, for one response body.
async fn answer(body: &str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let body = body.to_string();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut buffered = Vec::new();
            mock_http::read_request(&mut stream, &mut buffered)
                .await
                .ok();
            mock_http::write_response(
                &mut stream,
                200,
                &[("Content-Type", "application/json")],
                body.as_bytes(),
            )
            .await
            .ok();
        }
    });
    let address: Address = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
        .parse()
        .unwrap();
    match contract_import_with_timeout(
        &url,
        &NetworkWithExplorer::EthereumMainnet,
        &address,
        3,
        Duration::from_secs(5),
    )
    .await
    {
        Ok(ContractImportResult::Contract(data)) => format!("contract {:?}", data.name),
        Ok(ContractImportResult::NotVerified) => "not verified".to_string(),
        Ok(ContractImportResult::UnsupportedChain) => "unsupported chain".to_string(),
        Err(_) => "error".to_string(),
    }
}

/// A body carrying an `abi` string is the contract, whatever tag rides along;
/// any other body is answered by its tag, and an unknown or absent tag is an
/// error rather than a guess.
#[tokio::test]
async fn an_abi_string_is_the_contract_whatever_the_tag() {
    let names = [None, Some(Value::Null), Some(json!("Token"))];
    let abis = [None, Some(json!("[]")), Some(json!(5))];
    let tags = [
        None,
        Some("NotVerified"),
        Some("UnsupportedChain"),
        Some("Other"),
    ];
    let mut mismatches = Vec::new();
    for name in &names {
        for abi in &abis {
            for tag in tags {
                let mut body = serde_json::Map::new();
                if let Some(name) = name {
                    body.insert("contractName".to_string(), name.clone());
                }
                if let Some(abi) = abi {
                    body.insert("abi".to_string(), abi.clone());
                }
                if let Some(tag) = tag {
                    body.insert("tag".to_string(), json!(tag));
                }
                let expected = match (abi.as_ref().and_then(Value::as_str), tag) {
                    (Some(_), _) => format!(
                        "contract {:?}",
                        name.as_ref().and_then(Value::as_str).map(str::to_string)
                    ),
                    (None, Some("NotVerified")) => "not verified".to_string(),
                    (None, Some("UnsupportedChain")) => "unsupported chain".to_string(),
                    (None, _) => "error".to_string(),
                };
                let body = Value::Object(body).to_string();
                let observed = answer(&body).await;
                if observed != expected {
                    mismatches.push(format!("{body}: {observed} != {expected}"));
                }
            }
        }
    }
    assert_eq!(mismatches, Vec::<String>::new());
}
