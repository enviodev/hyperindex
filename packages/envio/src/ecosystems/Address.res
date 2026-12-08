type t

let schema = S.string->S.meta({name: "Address"})->(Utils.magic: S.t<string> => S.t<t>)

external toString: t => string = "%identity"

external unsafeFromString: string => t = "%identity"
