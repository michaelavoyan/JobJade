import { closeFs, flushFs } from "./shims/fs.ts";

/**
 * Everything the page owns: the config and database in OPFS, the mirror in
 * IndexedDB, browser storage keys, and any cached response. Keys live in the
 * settings file, so they go with it.
 */
export async function clearLocalData(): Promise<void> {
  await flushFs().catch(() => undefined);
  closeFs();

  try {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry("config", { recursive: true });
  } catch {
    // Nothing stored, or storage is unavailable: there is nothing to remove.
  }

  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("jobjade-fs");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });

  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("jobjade")) localStorage.removeItem(key);
    }
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith("jobjade")) sessionStorage.removeItem(key);
    }
  } catch {
    // Private mode may forbid storage; the reset still reloads.
  }

  if (typeof caches !== "undefined") {
    const names = await caches.keys();
    await Promise.all(names.map((name) => caches.delete(name)));
  }
}
