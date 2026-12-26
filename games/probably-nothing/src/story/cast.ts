/** The two who tell the story, and a tin robot who offers a hand on one ride. */
export type Speaker = "gm9" | "helpline" | "robot";

/** What a voice comes out of. */
export type Device = "radio" | "telephone" | "intercom";

export const CAST: Record<Speaker, { name: string; device: Device }> = {
  gm9: { name: "GM-9", device: "radio" },
  helpline: { name: "HELPLINE", device: "telephone" },
  robot: { name: "TIN ROBOT", device: "intercom" },
};
