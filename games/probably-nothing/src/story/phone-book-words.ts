/** The telephone book: every machine on the notebook has a number. */
export const PHONE_BOOK = {
  cover: "Telephone book",
  under: "for machines",
  pick: "Which machine do you want to ask?",
  orType: "Or type a machine's address:",
  paste: "Paste",
  lookUp: "Look it up",
  whatToCount: (name: string) => `${name}. What shall we count?`,
  looking: "Looking...",
  back: "Back",
  close: "Close the book",
  cannotPaste: "I can't paste here. Type it, or pick one.",
  notAnAddress: "An address is 0x and 40 numbers and letters, 0 to 9 and a to f.",
} as const;
