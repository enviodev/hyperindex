---
name: indexer-troubleshooting
description: >-
  Use when an RPC or HyperSync url fails with a TLS certificate error, such as
  "invalid peer certificate" or "UnknownIssuer".
metadata:
  managed-by: envio
---

# TLS certificate errors

The indexer trusts the operating system's certificate store and Mozilla's roots, not `NODE_EXTRA_CA_CERTS`. Behind a TLS-inspecting proxy, or for an endpoint on a private CA, add the CA to the system store, or point `SSL_CERT_FILE` at a PEM bundle that includes it, then restart the indexer.
