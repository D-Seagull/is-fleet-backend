/** TomTom takes only a few requests a second, from all our users together. */
const PAUSE_MS = 1_100;

/** Asks TomTom; "too many at once" (429) is asked again, twice at most. */
export async function askTomTom(
  url: string,
  timeoutMs: number,
): Promise<Response> {
  for (let tries = 1; ; tries++) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 429 || tries === 3) return res;
    // Not all of them at the same moment again.
    await new Promise((r) => setTimeout(r, PAUSE_MS * (1 + Math.random())));
  }
}
