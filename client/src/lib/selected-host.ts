// The node (fleet host) the Tasks page shows. The URL (?host=) wins; else the
// last node picked on Tasks or Fleet; else the hub ("local"). Kept in
// localStorage only as a convenience: it can be empty or throw (private mode).
export const HUB_ID = "local";
export const HOST_STORAGE_KEY = "pitasker:host";
const HOST_ID = /^[a-z0-9-]{1,32}$/;

export function readStoredHost(): string | null {
  try {
    const v = window.localStorage.getItem(HOST_STORAGE_KEY);
    return v && HOST_ID.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Remember the node; the hub or "" (Fleet: all hosts) forgets it. */
export function storeHost(id: string): void {
  try {
    if (!id || id === HUB_ID) window.localStorage.removeItem(HOST_STORAGE_KEY);
    else if (HOST_ID.test(id)) window.localStorage.setItem(HOST_STORAGE_KEY, id);
  } catch {
    /* storage unavailable: the URL still carries the choice */
  }
}

/** The node to show: ?host= from `search`, else the stored one, else the hub. */
export function selectedHost(search: string, stored: string | null): string {
  const fromUrl = new URLSearchParams(search).get("host");
  if (fromUrl && HOST_ID.test(fromUrl)) return fromUrl;
  return stored ?? HUB_ID;
}

/** The Tasks URL for a node. The hub is explicit too: a bare /tasks would let
 * the Builder open the node stored in localStorage instead (B2 review r7 #1). */
export function tasksHref(id: string): string {
  return `/tasks?host=${encodeURIComponent(id)}`;
}
