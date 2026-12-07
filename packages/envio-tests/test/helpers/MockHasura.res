// A local stand-in for Hasura's metadata API. It keeps every request the
// indexer sends, in arrival order, and answers each with what `reply` returns
// for its body: a 200 unless the test says otherwise.
type request = {
  path: string,
  role: option<string>,
  secret: option<string>,
  contentType: option<string>,
  body: JSON.t,
}

type reply = {status: int, body: JSON.t}

type t = {
  // What a config's `HASURA_GRAPHQL_ENDPOINT` would name.
  endpoint: string,
  requests: array<request>,
  close: unit => promise<unit>,
}

let succeeded = {status: 200, body: %raw(`{"message": "success"}`)}

let start: (~reply: JSON.t => reply=?) => promise<t> = %raw(`async function (reply) {
  const http = await import("node:http");
  const answer = reply ?? (() => ({ status: 200, body: { message: "success" } }));
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requests.push({
      path: req.url,
      role: req.headers["x-hasura-role"],
      secret: req.headers["x-hasura-admin-secret"],
      contentType: req.headers["content-type"],
      body,
    });
    const { status, body: replyBody } = answer(body);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(replyBody));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    endpoint: "http://127.0.0.1:" + server.address().port + "/v1/metadata",
    requests,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}`)
