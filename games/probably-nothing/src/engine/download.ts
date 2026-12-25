/** Milliseconds without a byte, after which a line counts as broken: some hang and never say so. */
const SILENCE = 10_000;
const GOES = 3;

/** A whole file. It may be slow, but it never hangs: a line that goes silent is dropped and tried again, and in the end this fails. */
export async function download(address: string): Promise<Response> {
  for (let go = 1; ; go++) {
    const control = new AbortController();
    let patience: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      clearTimeout(patience);
      patience = setTimeout(() => control.abort(new Error(`${address} went silent for ${SILENCE / 1000} seconds.`)), SILENCE);
    };
    wait();
    try {
      const { body, status, headers } = await fetch(address, { signal: control.signal });
      const heard = new TransformStream<Uint8Array, Uint8Array>({
        transform(piece, onwards) {
          wait();
          onwards.enqueue(piece);
        },
      });
      return new Response(await new Response(body?.pipeThrough(heard)).arrayBuffer(), { status, headers });
    } catch (error) {
      if (go === GOES) throw error;
    } finally {
      clearTimeout(patience);
    }
  }
}

/** Whether a new page could be had now. */
export const isPageReachable = (): Promise<boolean> => fetch(location.href, { cache: "no-store", signal: AbortSignal.timeout(SILENCE) }).then(({ ok }) => ok, () => false);
