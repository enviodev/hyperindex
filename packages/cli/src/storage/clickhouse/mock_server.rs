use std::sync::{Arc, Mutex};

use tokio::net::{TcpListener, TcpStream};

use super::ch_type::ChType;
use crate::sources::testing::mock_http;
use crate::storage::rows::{Cell, ReadKind};

pub(super) type StatementFn = dyn Fn(&str) -> (u16, String) + Send + Sync;

#[derive(Default)]
struct State {
    accepted: Vec<Vec<u8>>,
    statements: Option<Arc<StatementFn>>,
    statements_seen: Vec<String>,
    reject_next: usize,
    /// Reads still to be answered by closing the connection, as a stale pooled
    /// connection the server already let go of is.
    drop_next_reads: usize,
    reject_next_reads: usize,
    /// Inserts still to be accepted and then failed. The body is recorded as
    /// landed (the server took the rows), but the client is told it did not.
    accept_then_error: usize,
    rejection: String,
    rejection_status: u16,
    seen: usize,
    queries: usize,
    heads: Vec<String>,
    display_name: Option<String>,
    keep_alive: Option<String>,
}

pub(super) struct MockClickHouse {
    pub url: String,
    state: Arc<Mutex<State>>,
}

impl MockClickHouse {
    pub(super) async fn start(reject_next: usize) -> Self {
        Self::rejecting_with(reject_next, "Code: 241. DB::Exception: mock rejection").await
    }

    pub(super) async fn rejecting_with(reject_next: usize, rejection: &str) -> Self {
        Self::rejecting_with_status(reject_next, 500, rejection).await
    }

    pub(super) async fn rejecting_with_status(
        reject_next: usize,
        status: u16,
        rejection: &str,
    ) -> Self {
        Self::serving(State {
            reject_next,
            rejection: rejection.to_string(),
            rejection_status: status,
            ..Default::default()
        })
        .await
    }

    /// Records the next `n` insert bodies as accepted, then answers them with
    /// `rejection`. The case a timeout or unknown-status error is: the server
    /// took the rows and the client was told it did not.
    pub(super) async fn accepting_then_erroring(n: usize, rejection: &str) -> Self {
        Self::serving(State {
            accept_then_error: n,
            rejection: rejection.to_string(),
            rejection_status: 500,
            ..Default::default()
        })
        .await
    }

    pub(super) async fn answering_statements(statements: Arc<StatementFn>) -> Self {
        Self::serving(State {
            statements: Some(statements),
            ..Default::default()
        })
        .await
    }

    pub(super) async fn dropping_reads(n: usize, statements: Arc<StatementFn>) -> Self {
        Self::serving(State {
            statements: Some(statements),
            drop_next_reads: n,
            ..Default::default()
        })
        .await
    }

    pub(super) async fn rejecting_reads(
        n: usize,
        status: u16,
        rejection: &str,
        statements: Arc<StatementFn>,
    ) -> Self {
        Self::serving(State {
            statements: Some(statements),
            reject_next_reads: n,
            rejection: rejection.to_string(),
            rejection_status: status,
            ..Default::default()
        })
        .await
    }

    async fn serving(state: State) -> Self {
        let state = Arc::new(Mutex::new(state));
        let accept_state = state.clone();
        let url = listening(move |stream| {
            let state = accept_state.clone();
            tokio::spawn(async move {
                let _ = serve(stream, state).await;
            });
        })
        .await;
        Self { url, state }
    }

    /// Accepts connections and reads whatever is sent, but never answers:
    /// a server or load balancer that black-holes an established connection.
    /// Nothing short of a client-side timeout ends a request against this.
    pub(super) async fn start_unresponsive() -> Self {
        let mut held = Vec::new();
        let url = listening(move |stream| held.push(stream)).await;
        Self {
            url,
            state: Arc::new(Mutex::new(State::default())),
        }
    }

    pub(super) fn accepted(&self) -> Vec<Vec<u8>> {
        self.state.lock().unwrap().accepted.clone()
    }

    pub(super) fn inserts_seen(&self) -> usize {
        self.state.lock().unwrap().seen
    }

    pub(super) fn queries_seen(&self) -> usize {
        self.state.lock().unwrap().queries
    }

    pub(super) fn statements_seen(&self) -> Vec<String> {
        self.state.lock().unwrap().statements_seen.clone()
    }

    /// Answers with a `Keep-Alive` header, as a ClickHouse server does.
    pub(super) fn keep_alive(&self, value: &str) {
        self.state.lock().unwrap().keep_alive = Some(value.to_string());
    }

    pub(super) fn serve_as(&self, display_name: &str) {
        self.state.lock().unwrap().display_name = Some(display_name.to_string());
    }

    pub(super) fn heads(&self) -> Vec<String> {
        self.state.lock().unwrap().heads.clone()
    }

    pub(super) fn accepted_batches(&self) -> Vec<Vec<String>> {
        self.accepted()
            .iter()
            .map(|body| {
                super::row_binary::decode(body, &[(ChType::String, ReadKind::Text)])
                    .expect("accepted body is not a String column")
                    .into_iter()
                    .map(|cell| {
                        let Cell::Str(text) = cell else {
                            panic!("a String column read back as {cell:?}")
                        };
                        text.into_owned()
                    })
                    .collect()
            })
            .collect()
    }

    pub(super) fn accepted_strings(&self) -> Vec<String> {
        self.accepted_batches().into_iter().flatten().collect()
    }
}

/// Binds a port and hands every connection to `handle`, answering with the URL
/// the mock is reachable at.
async fn listening(mut handle: impl FnMut(TcpStream) + Send + 'static) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            handle(stream);
        }
    });
    url
}

async fn serve(mut stream: TcpStream, state: Arc<Mutex<State>>) -> std::io::Result<()> {
    let mut buffered: Vec<u8> = Vec::new();
    while let Some(request) = mock_http::read_request(&mut stream, &mut buffered).await? {
        state.lock().unwrap().heads.push(request.head);

        let (status, body) = if request.path.contains("INSERT") {
            let mut state = state.lock().unwrap();
            state.seen += 1;
            if state.reject_next > 0 {
                state.reject_next -= 1;
                (state.rejection_status, state.rejection.clone())
            } else {
                state.accepted.push(request.body);
                if state.accept_then_error > 0 {
                    state.accept_then_error -= 1;
                    (state.rejection_status, state.rejection.clone())
                } else {
                    (200, String::new())
                }
            }
        } else {
            let statement = String::from_utf8_lossy(&request.body).to_string();
            let (rejection, answer) = {
                let mut state = state.lock().unwrap();
                if state.drop_next_reads > 0 {
                    state.drop_next_reads -= 1;
                    return Ok(());
                }
                state.queries += 1;
                state.statements_seen.push(statement.clone());
                let rejection = (state.reject_next_reads > 0).then(|| {
                    state.reject_next_reads -= 1;
                    (state.rejection_status, state.rejection.clone())
                });
                (rejection, state.statements.clone())
            };
            match (rejection, answer) {
                (Some(rejection), _) => rejection,
                (None, Some(answer)) => answer(&statement),
                (None, None) => (
                    400,
                    "the store should not be querying the server".to_string(),
                ),
            }
        };
        let (display_name, keep_alive) = {
            let state = state.lock().unwrap();
            (state.display_name.clone(), state.keep_alive.clone())
        };
        let mut headers = vec![("Connection", "keep-alive")];
        if let Some(display_name) = &display_name {
            headers.push(("X-ClickHouse-Server-Display-Name", display_name.as_str()));
        }
        if let Some(keep_alive) = &keep_alive {
            headers.push(("Keep-Alive", keep_alive.as_str()));
        }
        mock_http::write_response(&mut stream, status, &headers, body.as_bytes()).await?;
    }
    Ok(())
}
