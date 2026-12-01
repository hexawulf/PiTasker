// A 3-second read cache of the crontab for the list views. Read-only (4.0):
// nothing writes the crontab, so there is nothing to invalidate.
import { readCrontab } from "./store";

type Snapshot = Awaited<ReturnType<typeof readCrontab>>;

let cache: { at: number; value: Snapshot | null } | null = null;
let inflight: Promise<Snapshot | null> | null = null;

/** The crontab as of at most 3 s ago; null when it cannot be read. */
export async function cachedCrontab(): Promise<Snapshot | null> {
  if (cache && Date.now() - cache.at < 3_000) return cache.value;
  if (!inflight) {
    const req = readCrontab()
      .then((value) => {
        cache = { at: Date.now(), value };
        return value;
      })
      .catch((e) => {
        console.warn(`[tasks] cannot read the crontab: ${(e as Error).message}`);
        cache = { at: Date.now(), value: null };
        return null;
      })
      .finally(() => {
        if (inflight === req) inflight = null;
      });
    inflight = req;
  }
  return inflight;
}
