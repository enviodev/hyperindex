//! Final pass (D) over the TLS setup: what `ssl` takes, and the trust store
//! `NODE_EXTRA_CA_CERTS` adds to. See `storage/final_d_invariant_tests.rs` for
//! the rest of the audit.

use rcgen::{BasicConstraints, CertificateParams, IsCa, KeyPair};

use super::trusted_roots;
use crate::storage::postgres::client::SslSetting;

fn ca_pem() -> String {
    let key = KeyPair::generate().unwrap();
    let mut params = CertificateParams::new(Vec::<String>::new()).unwrap();
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params.self_signed(&key).unwrap().pem()
}

/// T1: every mode the refusal lists is one `ssl` takes, and every mode it
/// takes is listed, so the message names the whole way out. Exhaustive over
/// the listed words, their case variants and the libpq modes not taken.
#[test]
fn t1_the_ssl_modes_taken_are_exactly_the_ones_the_refusal_lists() {
    let refusal = SslSetting::parse("nope").unwrap_err().to_string();
    let listed = refusal
        .split_once("Use one of ")
        .unwrap()
        .1
        .trim_end_matches('.')
        .split(", ")
        .map(str::to_string)
        .collect::<Vec<_>>();
    let candidates = listed
        .iter()
        .flat_map(|word| [word.clone(), word.to_uppercase()])
        .chain(["disable", "verify-ca", "1", "0", "", " true"].map(String::from))
        .collect::<Vec<_>>();
    let taken = candidates
        .iter()
        .filter(|word| SslSetting::parse(word).is_ok())
        .cloned()
        .collect::<Vec<_>>();
    assert_eq!(taken, listed);
}

/// T2: the trust store is the Mozilla roots and the system's, plus each CA
/// `NODE_EXTRA_CA_CERTS` names; a file that can't be read or holds a broken
/// certificate fails, naming the file.
#[test]
fn t2_extra_cas_add_to_the_roots_and_a_bad_file_names_itself() {
    let dir = tempdir::TempDir::new("envio-final-d-tls").unwrap();
    let write = |name: &str, content: &str| {
        let path = dir.path().join(name);
        std::fs::write(&path, content).unwrap();
        path
    };
    let base = trusted_roots(None).unwrap().len();
    let two = write("two.pem", &format!("{}{}", ca_pem(), ca_pem()));
    let broken = write(
        "broken.pem",
        "-----BEGIN CERTIFICATE-----\n!!!!\n-----END CERTIFICATE-----\n",
    );
    let missing = dir.path().join("missing.pem");
    let failure = |path: &std::path::Path| {
        trusted_roots(Some(path))
            .err()
            .is_some_and(|error| error.to_string().contains(&path.display().to_string()))
    };
    assert_eq!(
        (
            base >= webpki_roots::TLS_SERVER_ROOTS.len(),
            trusted_roots(Some(&two)).unwrap().len() - base,
            failure(&broken),
            failure(&missing),
        ),
        (true, 2, true, true)
    );
}

/// T2 (finding): a `NODE_EXTRA_CA_CERTS` holding no certificate at all, such
/// as a private key named by mistake, is taken without a word, so the CA the
/// operator meant to trust is silently missing and the failure surfaces later
/// as `UnknownIssuer`.
#[test]
#[ignore = "counterexample: a NODE_EXTRA_CA_CERTS file with no certificate in it (an empty file, \
            or a private key) is accepted and adds nothing"]
fn t2_an_extra_ca_file_without_a_certificate_is_refused() {
    let dir = tempdir::TempDir::new("envio-final-d-tls").unwrap();
    let key = dir.path().join("key.pem");
    std::fs::write(&key, KeyPair::generate().unwrap().serialize_pem()).unwrap();
    assert!(trusted_roots(Some(&key)).is_err());
}
