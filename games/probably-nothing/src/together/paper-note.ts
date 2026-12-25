import "./paper-note.css";

/** A sheet of paper over the game, for what has to be copied or followed: links and commands. It opens only when the player pressed for it. */
export function openNote(label: string, close: string, ...content: HTMLElement[]): void {
  document.querySelector(".paper-note")?.remove();
  const note = document.createElement("dialog");
  note.className = "paper-note";
  note.setAttribute("aria-label", label);
  const away = document.createElement("button");
  away.textContent = close;
  away.onclick = () => note.close();
  note.onclose = () => note.remove();
  // The game listens to every key and press, and would drive off.
  for (const kind of ["keydown", "keyup", "pointerdown", "pointerup", "wheel"] as const) note.addEventListener(kind, (event) => event.stopPropagation());
  note.append(...content, away);
  document.body.append(note);
  note.showModal();
}
