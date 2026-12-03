// Inspired by https://github.com/bloodyowl/rescript-express

type app

@module("express") external make: unit => app = "default"

type method =
  | @as("GET") Get
  | @as("POST") Post
  | @as("PUT") Put
  | @as("PATCH") Patch
  | @as("DELETE") Delete
  | @as("HEAD") Head
  | @as("OPTIONS") Options
  | @as("TRACE") Trace

type req = private {
  headers: dict<string>,
  method: method,
  query: dict<string>,
}
type res

type handler = (req, res) => unit
type middleware = (req, res, unit => unit) => unit

@send external use: (app, middleware) => unit = "use"
@send external useFor: (app, string, middleware) => unit = "use"

@send external get: (app, string, handler) => unit = "get"
@send external post: (app, string, handler) => unit = "post"

type server

@send external listen: (app, int) => server = "listen"
@send external onError: (server, @as("error") _, JsExn.t => unit) => unit = "on"

// res methods
@send external sendStatus: (res, int) => unit = "sendStatus"
@send external set: (res, string, string) => unit = "set"
@send external json: (res, JSON.t) => unit = "json"
@send external endWithData: (res, 'a) => res = "end"
@send external setHeader: (res, string, string) => unit = "setHeader"
