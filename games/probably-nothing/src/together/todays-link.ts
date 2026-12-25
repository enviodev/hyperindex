// Apart from everything else about the box, because the front door is to stay light.

/** `/today` has a preview of its own, where the game is put together with its address. Anywhere else it is `?today`. */
export const linkToToday = (address: string, hasPages: boolean): string => (hasPages ? `${address.replace(/\/$/, "")}/today` : `${address.replace(/[?#].*$/, "")}?today`);
export const isForToday = (search: string, page: string): boolean => new URLSearchParams(search).has("today") || /\/today(\.html)?$/.test(page);
/** Whoever goes on into the railway is no longer only here for the box, and opening the page again shouldn't send them back to it. */
export function leaveTodaysPage(): void {
  const address = new URL(location.href);
  if (!isForToday(address.search, address.pathname)) return;
  address.searchParams.delete("today");
  try {
    history.replaceState(history.state, "", `${new URL(".", document.baseURI).pathname}${address.search}${address.hash}`);
  } catch {
    // A page in a sandbox may not touch its address.
  }
}
