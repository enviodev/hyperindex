import { openNote } from "./paper-note.ts";

/** For whoever has their own indexer in a crate, and is curious what else is in there. In this order, on one card. */
export interface NextStep {
  /** What to do, in plain words. */
  text: string;
  /** Typed exactly like this. */
  command?: string;
  link?: string;
}

export const NEXT_STEPS: { title: string; steps: NextStep[]; after: { title: string; steps: NextStep[] } } = {
  title: "It's in your downloads. It is a real indexer: it reads a public blockchain and keeps what it finds in a database of your own.",
  steps: [
    { text: "Unzip it. Open a terminal in that folder." },
    { text: "Get a free token, and paste it into the file called .env. Never into a window that asks for twelve words.", link: "https://envio.dev/app/api-tokens" },
    { text: "With Node.js and Docker running, type:", command: "npm install && npm run dev" },
    { text: "Your answer is in the Answer table. The password is testing.", link: "http://localhost:8080" },
  ],
  after: {
    title: "Then ask it something of your own",
    steps: [
      { text: "Point one at any contract you like:", command: "pnpx envio init" },
      { text: "Read how:", link: "https://docs.envio.dev" },
    ],
  },
};

/** How to switch on what the player has just taken home. */
export function showNextSteps(): void {
  const list = (steps: NextStep[]) => {
    const element = document.createElement("ol");
    element.append(
      ...steps.map(({ text, command, link }) => {
        const step = document.createElement("li");
        step.append(text);
        if (command) {
          const typed = document.createElement("code");
          typed.textContent = command;
          step.append(" ", typed);
        }
        if (link) {
          const page = document.createElement("a");
          Object.assign(page, { href: link, target: "_blank", rel: "noopener", textContent: link.replace("https://", "").replace("http://", "") });
          step.append(" ", page);
        }
        return step;
      }),
    );
    return element;
  };
  const title = document.createElement("p");
  title.textContent = NEXT_STEPS.title;
  const after = document.createElement("p");
  after.textContent = NEXT_STEPS.after.title;
  openNote("What to do with it", "Back to the room", title, list(NEXT_STEPS.steps), after, list(NEXT_STEPS.after.steps));
}
