const DB_NAME = "super-pdf-viewer-merge";
const DB_VERSION = 2;
const STORE_NAME = "items";
const SESSION_STORE = "sessionFiles";

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(SESSION_STORE)) {
        db.createObjectStore(SESSION_STORE, { keyPath: "id" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Failed to open IndexedDB"));
  });
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed"));
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
  });
}

function normalizeBytes(bytes) {
  if (bytes instanceof Uint8Array) {
    return bytes;
  }
  if (bytes instanceof ArrayBuffer) {
    return new Uint8Array(bytes);
  }
  if (ArrayBuffer.isView(bytes)) {
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  return new Uint8Array(bytes);
}

function generateId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `merge-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeSlot(slot) {
  const n = Number(slot);
  return n === 2 || n === 3 ? n : 1;
}

function sortItems(items) {
  return [...items].sort((a, b) => {
    const orderDiff = (a.order ?? 0) - (b.order ?? 0);
    if (orderDiff !== 0) return orderDiff;
    return (a.addedAt ?? 0) - (b.addedAt ?? 0);
  });
}

/**
 * Returns all saved merge items for the given slot (1..3) sorted by `order` ascending.
 */
export async function getMergeItems(slot = 1) {
  const targetSlot = normalizeSlot(slot);
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const items = await requestToPromise(store.getAll());
    await transactionDone(tx);
    return sortItems(items.filter((item) => normalizeSlot(item.slot) === targetSlot));
  } finally {
    db.close();
  }
}

/**
 * Returns item counts per merge slot (1..3) and total.
 */
export async function getMergeCounts() {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const items = await requestToPromise(store.getAll());
    await transactionDone(tx);
    const counts = { 1: 0, 2: 0, 3: 0, total: 0 };
    for (const item of items) {
      const s = normalizeSlot(item.slot);
      counts[s]++;
      counts.total++;
    }
    return counts;
  } finally {
    db.close();
  }
}

/**
 * Persists a new PDF or single-page item in the given merge slot and returns it.
 */
export async function addMergeItem({ name, bytes, pageCount, slot = 1 }) {
  const targetSlot = normalizeSlot(slot);
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const existing = await requestToPromise(store.getAll());
    const maxOrder = existing
      .filter((item) => normalizeSlot(item.slot) === targetSlot)
      .reduce(
        (max, item) => (Number.isFinite(item.order) && item.order > max ? item.order : max),
        -1,
      );

    const item = {
      id: generateId(),
      slot: targetSlot,
      name: String(name || "document.pdf"),
      bytes: normalizeBytes(bytes),
      pageCount: Number(pageCount) || 0,
      order: maxOrder + 1,
      addedAt: Date.now(),
    };

    store.put(item);
    await transactionDone(tx);
    return item;
  } finally {
    db.close();
  }
}

/**
 * Deletes a merge item by id.
 */
export async function removeMergeItem(id) {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.delete(id);
    await transactionDone(tx);
  } finally {
    db.close();
  }
}

/**
 * Updates `order` to match the index in `orderedIds` within one transaction.
 */
export async function reorderMergeItems(orderedIds) {
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);

    for (let index = 0; index < orderedIds.length; index++) {
      const id = orderedIds[index];
      const item = await requestToPromise(store.get(id));
      if (item) {
        item.order = index;
        store.put(item);
      }
    }

    await transactionDone(tx);
  } finally {
    db.close();
  }
}

/**
 * Clears all items in the specified merge slot (leaving other slots intact).
 */
export async function clearMergeItems(slot = 1) {
  const targetSlot = normalizeSlot(slot);
  const db = await openDb();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const items = await requestToPromise(store.getAll());
    for (const item of items) {
      if (normalizeSlot(item.slot) === targetSlot) {
        store.delete(item.id);
      }
    }
    await transactionDone(tx);
  } finally {
    db.close();
  }
}

/**
 * Saves the current tab's opened local file so reloading the tab restores it.
 */
export async function saveSessionFile(id, { name, size, lastModified, bytes }) {
  const db = await openDb();
  try {
    const tx = db.transaction(SESSION_STORE, "readwrite");
    const store = tx.objectStore(SESSION_STORE);
    store.put({
      id,
      name: String(name || "document.pdf"),
      size: Number(size) || 0,
      lastModified: Number(lastModified) || 0,
      bytes: normalizeBytes(bytes),
      savedAt: Date.now(),
    });
    await transactionDone(tx);
  } finally {
    db.close();
  }
}

/**
 * Loads a previously saved tab session file by id.
 */
export async function getSessionFile(id) {
  if (!id) return null;
  const db = await openDb();
  try {
    const tx = db.transaction(SESSION_STORE, "readonly");
    const store = tx.objectStore(SESSION_STORE);
    const item = await requestToPromise(store.get(id));
    await transactionDone(tx);
    return item || null;
  } finally {
    db.close();
  }
}
