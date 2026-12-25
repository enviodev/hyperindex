import { openNote } from "./paper-note.ts";
import { COPY_NOTE } from "../story/together-lines.ts";

export type Outcome = "shared" | "copied" | "saved" | "shown" | "cancelled";

/** A share sheet is for phones. On a computer it is one more window, where copying is what people want. */
export const hasShareSheet = () => typeof navigator.share === "function" && matchMedia("(pointer: coarse)").matches;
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
  // Whatever is outside of an open dialog can't be selected.
  ([...document.querySelectorAll("dialog[open]")].at(-1) ?? document.body).append(field);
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

/** The phone's own menu with a link in it. "none": there is no such menu here, or it didn't open. */
export async function shareInMenu({ url, text }: { url: string; text: string }): Promise<"shared" | "cancelled" | "none"> {
  if (!hasShareSheet()) return "none";
  try {
    await navigator.share({ title: "Probably Nothing", text, url });
    return "shared";
  } catch (error) {
    return wasCancelled(error) ? "cancelled" : "none";
  }
}
/** Gets a link to a friend, in the first way that works here. Call it soon after something was pressed. */
export async function shareLink({ url, text }: { url: string; text: string }): Promise<Outcome> {
  const outcome = await shareInMenu({ url, text });
  return outcome === "none" ? copyLink(url, `${text} ${url}`) : outcome;
}
/** Where a browser won't copy, the link itself is held up, to be copied by hand. */
export async function copyLink(url: string, whole = url): Promise<"copied" | "shown"> {
  if (await copy(whole)) return "copied";
  showNote(url);
  return "shown";
}

/**
 * The same for a picture. `file` is ready beforehand: a browser that waits for one forgets that anything was pressed. Without `words`
 * the picture goes alone: some iPhones drop one of the two (https://bugs.webkit.org/show_bug.cgi?id=251500).
 */
export async function sharePicture({ file, words }: { file: File; words?: { url: string; text: string } }): Promise<"shared" | "saved" | "cancelled"> {
  if (hasShareSheet() && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], ...(words && { title: "Probably Nothing", text: `${words.text} ${words.url}` }) });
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

/** In a tab of its own, which knows nothing of this one. Where a page may open none, as in some frames, its address is held up. */
export function openTab(url: string): boolean {
  // With `noopener` in here, a tab that was blocked couldn't be told from one that wasn't.
  const tab = window.open("about:blank", "_blank");
  if (!tab) {
    showNote(url, COPY_NOTE.blocked);
    return false;
  }
  tab.opener = null;
  tab.location.href = url;
  return true;
}

/** The last resort: the link itself, on paper, with a button the browser believes in. */
function showNote(url: string, words: string = COPY_NOTE.title): void {
  const title = document.createElement("p");
  title.textContent = words;
  const field = document.createElement("input");
  field.readOnly = true;
  field.value = url;
  field.setAttribute("aria-label", words);
  const button = document.createElement("button");
  button.textContent = COPY_NOTE.copy;
  button.onclick = async () => {
    if (await copy(url)) button.textContent = COPY_NOTE.copied;
    else field.select();
  };
  openNote(words, COPY_NOTE.close, title, field, button);
  field.select();
}
