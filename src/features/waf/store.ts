import { BlocksApiError } from "@seliseblocks/client";
import { blocksClient } from "../../lib/blocks/client";
import type { StoredPolicy } from "./policy";
import type { TestRequest } from "./request";
import type { Verdict } from "./engine";

// Imported policies stay in this browser (IndexedDB; policy JSON is too large for localStorage). The test history
// is shared by the team in this project's Blocks Data (schema WafTest, see blocks/data/schemas).

export type HistoryEntry = {
  id: string; // the Blocks Data ItemId
  at: string;
  testedBy: string;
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
export type NewHistoryEntry = Omit<HistoryEntry, "id">;

// ---- policies (IndexedDB) ----

const DB = "kora-waf-tester";
const STORES = ["policies", "history"] as const; // history: only read once, to move it to Blocks Data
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

// ---- history (Blocks Data) ----

type WafTestRecord = {
  ItemId: string;
  at: string;
  testedBy: string | null;
  policyId: string;
  policyLabel: string;
  label: string | null;
  method: string;
  url: string;
  headers: string; // JSON of [name, value][]
  body: string | null;
  host: string;
  path: string;
  verdict: Verdict;
  score: number;
  rules: string[] | null;
  groups: string[] | null;
};

const FIELDS = ["at", "testedBy", "policyId", "policyLabel", "label", "method", "url", "headers", "body", "host", "path", "verdict", "score", "rules", "groups"];
const collection = blocksClient.data.collection<WafTestRecord>("WafTest", { fields: FIELDS });

// Every call goes through here so a refusal says what it means instead of "Blocks API 400".
const call = async <T,>(request: () => Promise<T>): Promise<T> => {
  try {
    return await request();
  } catch (failure) {
    if (!(failure instanceof BlocksApiError)) throw failure;
    const detail = describeBody(failure.body);
    const hint =
      failure.status === 400 || failure.status === 404
        ? " The shared history needs the WafTest schema in Blocks Data; run blocks data sync in the DoPilot repo."
        : failure.status === 401 || failure.status === 403
          ? " Your session may have expired or you lack access to the WafTest data; sign in again."
          : "";
    throw new Error(`Team history unavailable (Blocks Data ${failure.status}${detail ? `: ${detail}` : ""}).${hint}`);
  }
};
const tests = {
  list: (input: Parameters<typeof collection.list>[0]) => call(() => collection.list(input)),
  create: (record: Parameters<typeof collection.create>[0]) => call(() => collection.create(record)),
  update: (id: string, record: Parameters<typeof collection.update>[1]) => call(() => collection.update(id, record)),
  delete: (id: string) => call(() => collection.delete(id))
};

function describeBody(body: unknown): string {
  if (typeof body === "string") return body.slice(0, 200);
  const record = body as { errors?: { message?: string }[] | Record<string, string[]>; message?: string; title?: string } | null;
  if (!record) return "";
  if (Array.isArray(record.errors)) return record.errors.map((error) => error.message).filter(Boolean).join("; ");
  if (record.errors) return Object.values(record.errors).flat().join("; ");
  return record.message ?? record.title ?? "";
}

const toRecord = (entry: NewHistoryEntry): Omit<WafTestRecord, "ItemId"> => ({
  at: entry.at,
  testedBy: entry.testedBy,
  policyId: entry.policyId,
  policyLabel: entry.policyLabel,
  label: entry.label,
  method: entry.request.method,
  url: entry.request.url,
  headers: JSON.stringify(entry.request.headers),
  body: entry.request.body,
  host: entry.host,
  path: entry.path,
  verdict: entry.verdict,
  score: entry.score,
  rules: entry.rules,
  groups: entry.groups
});

function fromRecord(record: WafTestRecord): HistoryEntry {
  let headers: [string, string][] = [];
  try {
    headers = JSON.parse(record.headers) as [string, string][];
  } catch {
    // keep none
  }
  return {
    id: record.ItemId,
    at: record.at,
    testedBy: record.testedBy ?? "",
    policyId: record.policyId,
    policyLabel: record.policyLabel,
    label: record.label ?? "",
    request: { method: record.method, url: record.url, headers, body: record.body ?? "" },
    host: record.host,
    path: record.path,
    verdict: record.verdict,
    score: record.score ?? 0,
    rules: record.rules ?? [],
    groups: record.groups ?? []
  };
}

async function listHistory(): Promise<HistoryEntry[]> {
  const all: WafTestRecord[] = [];
  for (let pageNo = 1; pageNo <= 25; pageNo++) {
    const page = unwrap(await tests.list({ pageNo, pageSize: 200 }));
    all.push(...page.items);
    if (!page.hasNextPage) break;
  }
  // DateTime comes back in the gateway's format; normalise to ISO so dates sort and filter as text.
  return all.map(fromRecord).map((entry) => ({ ...entry, at: new Date(entry.at).toISOString() })).sort((a, b) => b.at.localeCompare(a.at));
}

/** Runs the calls a few at a time: a HAR file can hold hundreds of requests. */
async function inBatches<T>(items: T[], call: (item: T) => Promise<unknown>) {
  for (let start = 0; start < items.length; start += 8) await Promise.all(items.slice(start, start + 8).map(call));
}

/** History that older builds kept in this browser goes to Blocks Data once, then is removed here. */
async function moveLocalHistory() {
  const local = (await run<(NewHistoryEntry & { id: string })[]>("history", "readonly", (store) => store.getAll() as IDBRequest<(NewHistoryEntry & { id: string })[]>)) ?? [];
  if (!local.length) return 0;
  await inBatches(local, async ({ id, ...entry }) => {
    check(await tests.create(toRecord({ ...entry, testedBy: entry.testedBy ?? "" })));
    await run("history", "readwrite", (store) => store.delete(id));
  });
  return local.length;
}

export const wafStore = {
  listPolicies: async () => ((await run<StoredPolicy[]>("policies", "readonly", (store) => store.getAll() as IDBRequest<StoredPolicy[]>)) ?? []).sort((a, b) => b.importedAt.localeCompare(a.importedAt)),
  savePolicy: (policy: StoredPolicy) => run("policies", "readwrite", (store) => store.put(policy)),
  deletePolicy: (id: string) => run("policies", "readwrite", (store) => store.delete(id)),
  listHistory,
  moveLocalHistory,
  addHistory: (entries: NewHistoryEntry[]) => inBatches(entries, async (entry) => check(await tests.create(toRecord(entry)))),
  updateHistory: (entries: HistoryEntry[]) => inBatches(entries, async ({ id, ...entry }) => check(await tests.update(id, toRecord(entry)))),
  deleteHistory: (ids: string[]) => inBatches(ids, async (id) => check(await tests.delete(id)))
};

export const newId = () => crypto.randomUUID();

// The gateway answers { data: { getWafTests: { items, hasNextPage } } }, or { errors } when it refuses.
function unwrap(response: unknown): { items: WafTestRecord[]; hasNextPage: boolean } {
  failOnErrors(response);
  const record = response as { data?: Record<string, { items?: WafTestRecord[]; hasNextPage?: boolean } | undefined> };
  const page = record.data?.getWafTests ?? Object.values(record.data ?? {})[0];
  return { items: page?.items ?? [], hasNextPage: Boolean(page?.hasNextPage) };
}

// Mutations answer { data: { insertWafTest: { acknowledged, message } } }.
function check(response: unknown) {
  failOnErrors(response);
  const result = Object.values((response as { data?: Record<string, { acknowledged?: boolean; message?: string } | null> }).data ?? {})[0];
  if (result && result.acknowledged === false) throw new Error(result.message || "Blocks Data did not save the WAF test.");
  return response;
}

function failOnErrors(response: unknown) {
  const errors = (response as { errors?: { message?: string }[] }).errors;
  if (errors?.length) {
    const message = errors.map((error) => error.message).filter(Boolean).join("; ");
    // The schema is created with `blocks data sync`; until then the gateway does not know the query.
    if (/WafTest/i.test(message) && /(does not exist|not found|unknown|cannot query)/i.test(message))
      throw new Error("The WAF history's Blocks Data schema (WafTest) is not set up yet. Run blocks data sync in the DoPilot repo.");
    throw new Error(message || "Blocks Data refused the request.");
  }
}
