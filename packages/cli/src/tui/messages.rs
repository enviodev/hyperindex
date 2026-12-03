//! What envio's server has to say to this run (a release, an outage), shown
//! under the chains. Asked once, with the chains of the first update: which of
//! them HyperSync serves is part of the question.

use std::sync::mpsc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::state::{Messages, TuiChain, TuiMessage};
use super::Command;
use crate::logger::{BoundLogger, Level};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// Who asks, as `Tui.start` is told.
pub(super) struct Asker {
    pub url: String,
    pub version: String,
    pub api_token: Option<String>,
    pub ecosystem: String,
    pub logger: BoundLogger,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Question<'a> {
    envio_version: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    envio_api_token: Option<&'a str>,
    ecosystem: &'a str,
    hyper_sync_networks: Vec<u64>,
    rpc_networks: Vec<u64>,
}

#[derive(Deserialize)]
struct Answer {
    messages: Vec<TuiMessage>,
}

impl Asker {
    /// Asks off the drawing thread and hands the display what it learned.
    pub(super) fn ask(self, chains: &[TuiChain], display: mpsc::Sender<Command>) {
        let chains = chains.to_vec();
        napi::bindgen_prelude::spawn(async move {
            let _ = display.send(Command::Messages(self.messages(&chains).await));
        });
    }

    async fn messages(&self, chains: &[TuiChain]) -> Messages {
        let networks = |powered_by_hyper_sync: bool| {
            chains
                .iter()
                .filter(|chain| chain.powered_by_hyper_sync == powered_by_hyper_sync)
                .filter_map(|chain| chain.chain_id.parse().ok())
                .collect()
        };
        let question = Question {
            envio_version: &self.version,
            envio_api_token: self.api_token.as_deref(),
            ecosystem: &self.ecosystem,
            hyper_sync_networks: networks(true),
            rpc_networks: networks(false),
        };
        match self.fetch(&question).await {
            Ok(messages) => Messages::Loaded(messages),
            Err(err) => {
                self.logger.log(
                    Level::ERROR,
                    "Failed to load messages from envio server",
                    &json!({"url": self.url, "err": format!("{err:#}")}),
                );
                Messages::Failed
            }
        }
    }

    async fn fetch(&self, question: &Question<'_>) -> anyhow::Result<Vec<TuiMessage>> {
        let answer: Answer = reqwest::Client::builder()
            .connect_timeout(crate::hypersync_http::CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .build()?
            .post(&self.url)
            .json(question)
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        Ok(answer.messages)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};
    use tokio::net::TcpListener;

    use super::*;
    use crate::logger::Logger;
    use crate::sources::testing::mock_http;
    use crate::tui::state::MessageColor;

    /// Answers one request with `status` and `body`, and hands back what was
    /// asked.
    async fn envio_server(
        status: u16,
        body: &'static str,
    ) -> (String, tokio::task::JoinHandle<Value>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/api/hyperindex/init",
            listener.local_addr().unwrap()
        );
        let asked = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let request = mock_http::read_request(&mut stream, &mut Vec::new())
                .await
                .unwrap()
                .unwrap();
            mock_http::write_response(
                &mut stream,
                status,
                &[("Content-Type", "application/json")],
                body.as_bytes(),
            )
            .await
            .unwrap();
            json!({
                "method": request.method,
                "path": request.path,
                "body": serde_json::from_slice::<Value>(&request.body).unwrap(),
            })
        });
        (url, asked)
    }

    fn asker(url: String, logger: &Logger) -> Asker {
        Asker {
            url,
            version: "3.0.0".to_string(),
            api_token: Some("token".to_string()),
            ecosystem: "evm".to_string(),
            logger: logger.bind(vec![]),
        }
    }

    fn chain(chain_id: &str, powered_by_hyper_sync: bool) -> TuiChain {
        TuiChain {
            chain_id: chain_id.to_string(),
            powered_by_hyper_sync,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn asks_with_the_chains_by_source_and_shows_the_answer() {
        let (url, asked) = envio_server(
            200,
            r#"{"messages": [{"color": "danger", "content": "HyperSync is degraded"}]}"#,
        )
        .await;
        let logger = Logger::make_in_memory();
        let chains = [chain("1", true), chain("100", false), chain("8453", true)];
        let messages = asker(url, &logger).messages(&chains).await;
        assert_eq!(
            (messages, asked.await.unwrap(), logger.in_memory_lines()),
            (
                Messages::Loaded(vec![TuiMessage {
                    color: MessageColor::Danger,
                    content: "HyperSync is degraded".to_string(),
                }]),
                json!({
                    "method": "POST",
                    "path": "/api/hyperindex/init",
                    "body": {
                        "envioVersion": "3.0.0",
                        "envioApiToken": "token",
                        "ecosystem": "evm",
                        "hyperSyncNetworks": [1, 8453],
                        "rpcNetworks": [100],
                    },
                }),
                vec![],
            )
        );
    }

    #[tokio::test]
    async fn logs_an_answer_it_cant_show() {
        let (url, asked) = envio_server(500, r#"{"error": "down"}"#).await;
        let logger = Logger::make_in_memory();
        let messages = asker(url.clone(), &logger).messages(&[]).await;
        asked.await.unwrap();
        assert_eq!(
            (messages, logger.in_memory_lines()),
            (
                Messages::Failed,
                vec![json!({
                    "level": "error",
                    "msg": "Failed to load messages from envio server",
                    "url": url,
                    "err": format!("HTTP status server error (500 Error) for url ({url})"),
                })],
            )
        );
    }
}
