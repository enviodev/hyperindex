import { openNote } from "./paper-note.ts";
import { COPY_NOTE } from "../story/together-lines.ts";

export type Outcome = "shared" | "copied" | "saved" | "shown" | "cancelled";

/** A share sheet is for phones. On a computer it is one more window, where copying is what people want. */
const hasShareSheet = () => typeof navigator.share === "function" && matchMedia("(pointer: coarse)").matches;
/** Whether a picture can go along. It has to be ready beforehand. */
export const sharesPictures = (): boolean => hasShareSheet() && navigator.canShare?.({ files: [new File([""], "picture.png", { type: "image/png" })] }) === true;
/** Opens X with a post to change, throw away or send. Spaces as X documents them, and not as "+". */
export const postOnX = ({ url, text }: { url: string; text: string }): string => `https://x.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
const wasCancelled = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Not https, or a page in a frame that wasn't given `clipboard-write`.
    return copyByHand(text);
  }
}
function copyByHand(text: string): boolean {
  const before = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.style.cssText = "position:fixed;top:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    // Whoever plays with keys stays where they were.
    if (before instanceof HTMLElement) before.focus();
  }
}

/** Gets a link to a friend, in the first way that works here. Call it soon after something was pressed. */
export async function shareLink({ url, text }: { url: string; text: string }): Promise<Outcome> {
  if (hasShareSheet()) {
    try {
      await navigator.share({ title: "Probably Nothing", text, url });
      return "shared";
    } catch (error) {
      if (wasCancelled(error)) return "cancelled";
    }
  }
  if (await copy(`${text} ${url}`)) return "copied";
  showNote(url);
  return "shown";
}

/** The same for a picture. `file` is ready beforehand: a browser that waits for one forgets that anything was pressed. */
export async function sharePicture({ file, url, text }: { file: File; url: string; text: string }): Promise<Outcome> {
  if (hasShareSheet() && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: "Probably Nothing", text: `${text} ${url}` });
      return "shared";
    } catch (error) {
      if (wasCancelled(error)) return "cancelled";
    }
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  return "saved";
}

/** The last resort: the link itself, on paper, with a button the browser believes in. */
function showNote(url: string): void {
  const title = document.createElement("p");
  title.textContent = COPY_NOTE.title;
  const field = document.createElement("input");
  field.readOnly = true;
  field.value = url;
  field.setAttribute("aria-label", COPY_NOTE.title);
  const button = document.createElement("button");
  button.textContent = COPY_NOTE.copy;
  button.onclick = async () => {
    if (await copy(url)) button.textContent = COPY_NOTE.copied;
    else field.select();
  };
  openNote(COPY_NOTE.title, COPY_NOTE.close, title, field, button);
  field.select();
}
