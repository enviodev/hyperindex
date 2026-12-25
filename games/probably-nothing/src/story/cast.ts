export type Speaker = "gm9" | "quorum" | "nonce" | "max" | "serpent" | "limiter" | "gentleman" | "ines" | "robot" | "child";

/** What a voice comes out of. */
export type Device = "radio" | "telephone" | "intercom" | "air";

export const CAST: Record<Speaker, { name: string; device: Device }> = {
  gm9: { name: "GM-9", device: "radio" },
  quorum: { name: "QUORUM", device: "telephone" },
  nonce: { name: "NONCE", device: "radio" },
  max: { name: "MAX", device: "radio" },
  serpent: { name: "ser_pent", device: "radio" },
  limiter: { name: "LIMITER", device: "intercom" },
  gentleman: { name: "A GENTLEMAN", device: "radio" },
  ines: { name: "INES", device: "air" },
  robot: { name: "TIN ROBOT", device: "intercom" },
  child: { name: "SOMEBODY", device: "air" },
};
