/** What a page of the game may load: nothing from anywhere else. docs/HOSTING.md gives the same to other hosts. */
export const POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; font-src 'self'; media-src 'self'; connect-src 'self' blob: data:; worker-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'self'";
