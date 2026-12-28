/** The three chapters about the envelope are at an address of their own, beside the whole story: `?envelope`. */
export const isForEnvelope = (search: string): boolean => new URLSearchParams(search).has("envelope");
export function goToEnvelopePage(): void {
  const address = new URL(location.href);
  address.searchParams.set("envelope", "");
  history.replaceState(history.state, "", address);
}
/** Whoever opens the page again after this gets the whole story. */
export function leaveEnvelopePage(): void {
  const address = new URL(location.href);
  address.searchParams.delete("envelope");
  history.replaceState(history.state, "", address);
}
