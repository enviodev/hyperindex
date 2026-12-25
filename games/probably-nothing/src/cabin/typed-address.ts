/** The box takes at most the 0x and 40 digits of an address. Anything longer may be a private key, so it is dropped whole, never cut to fit. */
const LENGTH = 42;

export const NOT_AN_ADDRESS = "That's not an address, so I threw it away. If it was a secret, never put it in a window. Not even mine.";

export interface TypedAddress {
  address: string;
  problem: string;
}

const REFUSED: TypedAddress = { address: "", problem: NOT_AN_ADDRESS };

export const isAddress = (text: string): boolean => /^0x[0-9a-fA-F]{40}$/.test(text);

export function pastedAddress(text: string): TypedAddress {
  const address = text.trim();
  return isAddress(address) ? { address, problem: "" } : REFUSED;
}

export function typedAddress(address: string, key: string): TypedAddress {
  if (!/^[0-9a-fA-FxX]$/.test(key)) return { address, problem: "" };
  return address.length < LENGTH ? { address: address + key, problem: "" } : REFUSED;
}
