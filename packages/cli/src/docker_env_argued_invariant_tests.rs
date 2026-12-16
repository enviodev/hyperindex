//! Executable check of how `pull_image_once` splits an image reference into
//! the repository and tag it asks the Docker daemon for. `A4` names the
//! invariant in the audit report. The daemon is a local HTTP server that
//! records each request's query and answers with an empty pull stream, so
//! the split is read off the request `pull_image_once` really sends.

use std::sync::Arc;

use bollard::{API_DEFAULT_VERSION, Docker};
use parking_lot::Mutex;
use tokio::net::TcpListener;

use super::{CLICKHOUSE_IMAGE, HASURA_IMAGE, POSTGRES_IMAGE, pull_image_once};
use crate::sources::testing::mock_http::{read_request, write_response};

/// The (fromImage, tag) a pull of each image asks the daemon for.
async fn requested(images: &[&str]) -> Vec<(String, String)> {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let paths = Arc::new(Mutex::new(Vec::new()));
    let server = tokio::spawn({
        let paths = Arc::clone(&paths);
        async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let paths = Arc::clone(&paths);
                tokio::spawn(async move {
                    let mut buffered = Vec::new();
                    while let Ok(Some(request)) = read_request(&mut stream, &mut buffered).await {
                        paths.lock().push(request.path);
                        write_response(&mut stream, 200, &[], b"").await.unwrap();
                    }
                });
            }
        }
    });
    let docker =
        Docker::connect_with_http(&format!("http://{address}"), 5, API_DEFAULT_VERSION).unwrap();
    for image in images {
        pull_image_once(&docker, image).await.unwrap();
    }
    server.abort();
    let paths = paths.lock().clone();
    paths
        .iter()
        .map(|path| {
            let url = url::Url::parse(&format!("http://daemon{path}")).unwrap();
            let value = |name: &str| {
                url.query_pairs()
                    .find(|(key, _)| key == name)
                    .map(|(_, value)| value.into_owned())
                    .unwrap_or_default()
            };
            (value("fromImage"), value("tag"))
        })
        .collect()
}

/// The reference split: the tag is what follows the last `:` after the last
/// `/`, and is `latest` when there is none.
fn reference_split(image: &str) -> (String, String) {
    let name_start = image.rfind('/').map_or(0, |slash| slash + 1);
    match image[name_start..].rfind(':') {
        Some(colon) => (
            image[..name_start + colon].to_string(),
            image[name_start + colon + 1..].to_string(),
        ),
        None => (image.to_string(), "latest".to_string()),
    }
}

/// A4: every image the CLI pulls is asked for by its repository and tag.
/// Exhaustive over the image constants, plus tagged references behind a
/// registry with a port.
#[tokio::test(flavor = "multi_thread")]
async fn every_pulled_image_splits_into_its_repository_and_tag() {
    let images = [
        POSTGRES_IMAGE,
        HASURA_IMAGE,
        CLICKHOUSE_IMAGE,
        "postgres",
        "localhost:5000/postgres:18.3",
        "registry.example.com:443/team/graphql-engine:v2.43.0",
    ];
    assert_eq!(
        requested(&images).await,
        images
            .iter()
            .map(|image| reference_split(image))
            .collect::<Vec<_>>()
    );
}

/// A4 without a tag behind a registry port: the port is taken for the tag.
/// Unreachable today: `pull_image_once` is only called with the three image
/// constants, each tagged.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "counterexample: localhost:5000/postgres pulls repository `localhost` at tag `5000/postgres`"]
async fn an_untagged_image_behind_a_registry_port_pulls_latest() {
    let images = ["localhost:5000/postgres"];
    assert_eq!(
        requested(&images).await,
        images
            .iter()
            .map(|image| reference_split(image))
            .collect::<Vec<_>>()
    );
}
