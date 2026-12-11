//! What envio's server has to say to this run (a release, an outage), shown
//! under the chains. Asked once, as the display starts.

use std::sync::mpsc;

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::state::{Messages, TuiMessage};
use super::Command;
use crate::logger::{BoundLogger, Level};
use crate::storage::postgres::hasura::{FETCH_CONNECT_TIMEOUT, FETCH_READ_TIMEOUT};

pub(super) struct Asker {
    pub url: String,
    pub question: Question,
    pub logger: BoundLogger,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Question {
    pub envio_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub envio_api_token: Option<String>,
    pub ecosystem: String,
    pub hyper_sync_networks: Vec<i64>,
    pub rpc_networks: Vec<i64>,
}

#[derive(Deserialize)]
struct Answer {
    messages: Vec<TuiMessage>,
}

impl Asker {
    /// Asks off the drawing thread and hands the display what it learned.
    #[expect(
        clippy::disallowed_methods,
        reason = "the terminal UI asking a remote API, outside the indexer's loop"
    )]
    pub(super) fn ask(self, display: mpsc::Sender<Command>) {
        napi::bindgen_prelude::spawn(async move {
            let _ = display.send(Command::Messages(self.messages().await));
        });
    }

    async fn messages(&self) -> Messages {
        match self.fetch().await {
            Ok(messages) => Messages::Loaded(messages),
            Err(err) => {
                self.logger.log(
                    Level::ERROR,
                    "Failed to load messages from envio server",
                    &json!({"err": format!("{err:#}")}),
                );
                Messages::Failed
            }
        }
    }

    /// Any status will do, as long as the body holds the messages.
    async fn fetch(&self) -> anyhow::Result<Vec<TuiMessage>> {
        let answer: Answer = reqwest::Client::builder()
            .connect_timeout(FETCH_CONNECT_TIMEOUT)
            .read_timeout(FETCH_READ_TIMEOUT)
            .build()?
            .post(&self.url)
            .json(&self.question)
            .send()
            .await?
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
            question: Question {
                envio_version: "3.0.0".to_string(),
                envio_api_token: Some("token".to_string()),
                ecosystem: "evm".to_string(),
                hyper_sync_networks: vec![1, 8453],
                rpc_networks: vec![100],
            },
            logger: logger.bind(vec![]),
        }
    }

    #[tokio::test]
    async fn asks_and_shows_the_answer() {
        let (url, asked) = envio_server(
            200,
            r#"{"messages": [{"color": "danger", "content": "HyperSync is degraded"}]}"#,
        )
        .await;
        let logger = Logger::make_in_memory();
        let messages = asker(url, &logger).messages().await;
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
    async fn shows_messages_whatever_the_status() {
        let (url, asked) = envio_server(503, r#"{"messages": []}"#).await;
        let logger = Logger::make_in_memory();
        let messages = asker(url, &logger).messages().await;
        asked.await.unwrap();
        assert_eq!(
            (messages, logger.in_memory_lines()),
            (Messages::Loaded(vec![]), vec![])
        );
    }

    #[tokio::test]
    async fn logs_an_answer_it_cant_show() {
        let (url, asked) = envio_server(500, r#"{"error": "down"}"#).await;
        let logger = Logger::make_in_memory();
        let messages = asker(url, &logger).messages().await;
        asked.await.unwrap();
        assert_eq!(
            (messages, logger.in_memory_lines()),
            (
                Messages::Failed,
                vec![json!({
                    "level": "error",
                    "msg": "Failed to load messages from envio server",
                    "err": "error decoding response body: missing field `messages` at line 1 column 17",
                })],
            )
        );
    }
}
