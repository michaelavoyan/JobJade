/**
 * Signed-index sync timing shared by the UI request and the engine fetch.
 *
 * The engine stops waiting for the published index after INDEX_FETCH_TIMEOUT_MS;
 * the UI request waits longer so the fallback response arrives instead of
 * racing the same deadline.
 */
export const INDEX_FETCH_TIMEOUT_MS = 10_000;
export const INDEX_SYNC_REQUEST_TIMEOUT_MS = 15_000;
