module Hex = {
  type t
  /**No string validation in schema*/
  let schema =
    S.string->S.meta({name: "EVM.Hex"})->(Utils.magic: S.t<string> => S.t<t>)
  external fromStringUnsafe: string => t = "%identity"
  external toStrings: array<t> => array<string> = "%identity"
}

module Abi = {
  type t
}
