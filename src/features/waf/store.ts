import type { StoredPolicy } from "./policy";
import type { TestRequest } from "./request";
import type { Verdict } from "./engine";

// Imported policies and the test history stay in this browser (IndexedDB): policy JSON is too large for
// localStorage, and requests may carry business data that should not leave the tester's machine.

export type HistoryEntry = {
  id: string;
  at: string;
  policyId: string;
  policyLabel: string;
  label: string;
  request: TestRequest; // with secrets masked
  host: string;
  path: string;
  verdict: Verdict;
  score: number;
  rules: string[];
  groups: string[];
};

const DB = "kora-waf-tester";
const STORES = ["policies", "history"] as const;
type StoreName = (typeof STORES)[number];

let opening: Promise<IDBDatabase> | null = null;
function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      for (const name of STORES) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name, { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return opening;
}

async function run<T>(store: StoreName, mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = action(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onerror = () => reject(transaction.error);
  });
}

export const wafStore = {
  listPolicies: async () => ((await run<StoredPolicy[]>("policies", "readonly", (store) => store.getAll() as IDBRequest<StoredPolicy[]>)) ?? []).sort((a, b) => b.importedAt.localeCompare(a.importedAt)),
  savePolicy: (policy: StoredPolicy) => run("policies", "readwrite", (store) => store.put(policy)),
  deletePolicy: (id: string) => run("policies", "readwrite", (store) => store.delete(id)),
  listHistory: async () => ((await run<HistoryEntry[]>("history", "readonly", (store) => store.getAll() as IDBRequest<HistoryEntry[]>)) ?? []).sort((a, b) => b.at.localeCompare(a.at)),
  saveHistory: (entries: HistoryEntry[]) => run("history", "readwrite", (store) => entries.forEach((entry) => store.put(entry))),
  deleteHistory: (ids: string[]) => run("history", "readwrite", (store) => ids.forEach((id) => store.delete(id)))
};

export const newId = () => crypto.randomUUID();
