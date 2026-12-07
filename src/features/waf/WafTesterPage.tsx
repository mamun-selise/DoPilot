import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Braces, ClipboardPaste, FileJson, GitCompareArrows, Play, ShieldHalf, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useT } from "../../lib/i18n/LocalizationProvider";
import { ActionButton } from "../../shared/ui/ActionButton";
import { Alert } from "../../shared/ui/Alert";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../shared/ui/EmptyState";
import { PageHeader } from "../../shared/ui/PageHeader";
import { useCurrentUser, userDisplayName } from "../profile/useCurrentUser";
import { runTest, resolveUrl, type TestResult } from "./engine";
import { readPolicy, type Policy, type StoredPolicy } from "./policy";
import { headersToText, maskRequest, parseHar, textToHeaders, type TestRequest } from "./request";
import { SIGNATURES } from "./signatures";
import { wafStore, type HistoryEntry, type NewHistoryEntry } from "./store";
import { ComparePoliciesDialog, CurlDialog, ImportPolicyDialog, policyName } from "./WafDialogs";
import { WafHistory } from "./WafHistory";
import { WafResult } from "./WafResult";

const ACTIVE_KEY = "blocks-app:waf:policy";
const HOST_KEY = "blocks-app:waf:host";
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
type Dialog = "import" | "curl" | "compare" | "delete" | { purgeDays: number } | null;

// WAF tester: paste a request (cURL or HAR), see whether the imported Azure WAF policy would block it, which rules
// fire on which field, and the exclusion that would let it through. Tests run in the browser; policies stay there
// too, while the history is shared by the team in Blocks Data.
export function WafTesterPage() {
  const { t } = useT();
  const queryClient = useQueryClient();
  const policies = useQuery({ queryKey: ["waf", "policies"], queryFn: wafStore.listPolicies });
  const history = useQuery({ queryKey: ["waf", "history"], queryFn: wafStore.listHistory, refetchInterval: 30_000, retry: false });
  const me = useCurrentUser();
  const [activeId, setActiveId] = useState(() => localStorage.getItem(ACTIVE_KEY) ?? "");
  const [host, setHost] = useState(() => localStorage.getItem(HOST_KEY) ?? "");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [form, setForm] = useState({ method: "POST", url: "", headers: "", body: "", label: "", clientIp: "", country: "" });
  const [result, setResult] = useState<TestResult | null>(null);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [batchReport, setBatchReport] = useState("");
  const [rerunReport, setRerunReport] = useState("");
  const harInput = useRef<HTMLInputElement>(null);

  const list = policies.data ?? [];
  const stored = list.find((policy) => policy.id === activeId) ?? list[0];
  const parsed = useMemo<{ policy: Policy | null; error: string }>(() => {
    if (!stored) return { policy: null, error: "" };
    try {
      return { policy: readPolicy(stored.raw), error: "" };
    } catch (failure) {
      return { policy: null, error: (failure as Error).message };
    }
  }, [stored]);
  const policy = parsed.policy;

  useEffect(() => {
    if (stored && stored.id !== activeId) setActiveId(stored.id);
  }, [stored?.id]);
  useEffect(() => localStorage.setItem(ACTIVE_KEY, activeId), [activeId]);
  useEffect(() => localStorage.setItem(HOST_KEY, host), [host]);
  // A policy whose custom rules name hosts starts on the first of them.
  useEffect(() => {
    if (!host && policy?.hosts[0]) setHost(policy.hosts[0]);
  }, [policy]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["waf"] });

  // Tests from before the history was shared were kept in this browser; move them to Blocks Data once.
  const moved = useRef(false);
  useEffect(() => {
    if (!history.isSuccess || moved.current) return;
    moved.current = true;
    wafStore
      .moveLocalHistory()
      .then((count) => {
        if (count) void refresh();
      })
      .catch(() => undefined);
  }, [history.isSuccess]);
  const request = (): TestRequest => ({ method: form.method, url: form.url.trim() || "/", headers: textToHeaders(form.headers), body: form.body });
  const context = () => ({ host, clientIp: form.clientIp.trim() || undefined, country: form.country.trim() || undefined });

  const entryFor = (tested: TestRequest, outcome: TestResult, label: string, base?: HistoryEntry): NewHistoryEntry => {
    const active = outcome.hits.filter((hit) => hit.state === "active");
    return {
      at: base?.at ?? new Date().toISOString(),
      testedBy: base?.testedBy ?? userDisplayName(me.data),
      policyId: stored!.id,
      policyLabel: policyName(stored!),
      label,
      request: maskRequest(tested),
      host: outcome.host,
      path: outcome.path,
      verdict: outcome.verdict,
      score: outcome.score,
      rules: [...new Set(active.map((hit) => hit.ruleId))],
      groups: [...new Set(active.map((hit) => hit.group))]
    };
  };

  // The verdict is worked out here and shown at once; saving it to the team history is separate, so a history
  // problem never hides the result.
  const test = useMutation({
    mutationFn: async (tested: TestRequest) => {
      const outcome = runTest(tested, policy!, context());
      setResult(outcome);
      setSaveError("");
      try {
        await wafStore.addHistory([entryFor(tested, outcome, form.label.trim())]);
        void refresh();
      } catch (failure) {
        setSaveError((failure as Error).message);
      }
      return outcome;
    },
    onError: (failure) => setError((failure as Error).message)
  });

  const batch = useMutation({
    mutationFn: async (file: File) => {
      const requests = parseHar(await file.text()).slice(0, 500);
      const entries = requests.map((each) => entryFor(each, runTest(each, policy!, { host }), `HAR: ${file.name}`));
      setSaveError("");
      try {
        await wafStore.addHistory(entries);
      } catch (failure) {
        setSaveError((failure as Error).message);
      }
      return entries;
    },
    onSuccess: (entries) => {
      setBatchReport(fill(t("waf.batch.done"), { count: entries.length, blocked: entries.filter((entry) => entry.verdict === "block" || entry.verdict === "log").length }));
      void refresh();
    },
    onError: (failure) => setBatchReport((failure as Error).message)
  });

  const rerun = useMutation({
    mutationFn: async () => {
      const entries = history.data ?? [];
      let changed = 0;
      const updated = entries.flatMap((entry) => {
        const outcome = runTest(entry.request, policy!, { host: entry.host });
        const next = { ...entryFor(entry.request, outcome, entry.label, entry), id: entry.id };
        // Only results that changed are written back; the rest of the team's history stays as it was.
        if (next.verdict === entry.verdict && next.score === entry.score && next.policyId === entry.policyId) return [];
        if (next.verdict !== entry.verdict || next.score !== entry.score) changed++;
        return [next];
      });
      await wafStore.updateHistory(updated);
      return { total: entries.length, changed };
    },
    onSuccess: (report) => {
      setRerunReport(fill(t("waf.history.rerunDone"), report));
      void refresh();
    }
  });

  const oldEntries = (days: number) => {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    return (history.data ?? []).filter((entry) => entry.at < cutoff);
  };
  const purge = useMutation({
    mutationFn: (days: number) => wafStore.deleteHistory(oldEntries(days).map((entry) => entry.id)),
    onSettled: () => void refresh()
  });

  function load(tested: TestRequest, label = "") {
    const url = resolveUrl(tested, host);
    if (/^https?:\/\//i.test(tested.url)) setHost(url.hostname);
    setForm({ ...form, method: tested.method, url: url.pathname + url.search, headers: headersToText(tested.headers), body: tested.body, label });
    setResult(null);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (policy) test.mutate(request());
  }

  function formatJson() {
    try {
      setForm({ ...form, body: JSON.stringify(JSON.parse(form.body), null, 2) });
      setError("");
    } catch {
      setError(t("waf.request.notJson"));
    }
  }

  const counts = policy ? customCounts(policy, host) : null;

  return (
    <section className="wide">
      <PageHeader title={t("waf.title")} subtitle={t("waf.subtitle")} />

      <div className="panel waf-bar">
        <span className="waf-engine" title={t("waf.engine.hint")}>
          <span className="waf-dot" />
          {fill(t("waf.engine"), { count: SIGNATURES.length })}
        </span>
        <label className="waf-inline">
          {t("waf.host")}
          <input list="waf-hosts" value={host} onChange={(event) => setHost(event.target.value.trim())} placeholder="app.example.com" />
          <datalist id="waf-hosts">
            {policy?.hosts.map((each) => <option key={each} value={each} />)}
          </datalist>
        </label>
        <label className="waf-inline waf-policy-select">
          {t("waf.policy")}
          <select value={stored?.id ?? ""} onChange={(event) => setActiveId(event.target.value)} disabled={!list.length}>
            {!list.length ? <option value="">{t("waf.policy.none")}</option> : null}
            {list.map((each) => (
              <option key={each.id} value={each.id}>
                {policyName(each)}
                {each.id === stored?.id ? ` (${t("waf.policy.active")})` : ""}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="icon-button" onClick={() => setDialog("import")}>
          <Upload size={16} />
          {t("waf.policy.import")}
        </button>
        <button type="button" className="icon-button" disabled={list.length < 2} onClick={() => setDialog("compare")}>
          <GitCompareArrows size={16} />
          {t("waf.policy.compare")}
        </button>
        {stored ? (
          <button type="button" className="icon-button" onClick={() => setDialog("delete")} title={t("waf.policy.delete")} aria-label={t("waf.policy.delete")}>
            <Trash2 size={16} />
          </button>
        ) : null}
        {stored && policy && counts ? (
          <p className="muted waf-policy-line">
            {fill(t("waf.policy.summary"), {
              name: policyName(stored),
              kind: policy.kind === "FrontDoor" ? "Front Door" : "Application Gateway",
              sets: policy.ruleSets.map((set) => `${set.type} ${set.version}`).join(", ") || "-",
              mode: policy.mode,
              disabled: policy.overrides.filter((rule) => !rule.enabled).length,
              exclusions: policy.exclusions.length
            })}{" "}
            {fill(t("waf.policy.custom"), counts)}
          </p>
        ) : null}
      </div>
      {parsed.error ? <Alert tone="error">{parsed.error}</Alert> : null}

      {!stored ? (
        <EmptyState
          icon={<ShieldHalf size={22} />}
          title={t("waf.empty.title")}
          description={t("waf.empty.body")}
          action={
            <ActionButton type="button" icon={<Upload size={16} />} onClick={() => setDialog("import")}>
              {t("waf.policy.import")}
            </ActionButton>
          }
        />
      ) : (
        <div className="waf-grid">
          <form className="panel waf-request" onSubmit={submit}>
            <h3 className="waf-panel-title">{t("waf.request.title")}</h3>
            <div className="waf-row">
              <button type="button" className="icon-button waf-outline" onClick={() => setDialog("curl")}>
                <ClipboardPaste size={16} />
                {t("waf.request.paste")}
              </button>
              <button type="button" className="icon-button waf-outline" disabled={!policy || batch.isPending} onClick={() => harInput.current?.click()}>
                <FileJson size={16} />
                {batch.isPending ? t("waf.batch.working") : t("waf.request.har")}
              </button>
              <input
                ref={harInput}
                type="file"
                accept=".har,application/json"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) batch.mutate(file);
                  event.target.value = "";
                }}
              />
            </div>
            {batchReport ? <Alert tone="info">{batchReport}</Alert> : null}
            <div className="waf-method-row">
              <label className="form-field">
                <span>{t("waf.request.method")}</span>
                <select value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>
                  {[...new Set([...METHODS, form.method])].map((method) => (
                    <option key={method}>{method}</option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span>{t("waf.request.path")}</span>
                <input className="waf-mono" value={form.url} onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="/api/orders?id=1" />
              </label>
            </div>
            <label className="form-field">
              <span>{t("waf.request.headers")}</span>
              <textarea className="waf-mono" rows={7} value={form.headers} onChange={(event) => setForm({ ...form, headers: event.target.value })} placeholder={"accept: application/json\ncontent-type: application/json"} />
            </label>
            <label className="form-field">
              <span>{t("waf.request.body")}</span>
              <textarea className="waf-mono" rows={12} value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })} />
            </label>
            <div className="form-grid">
              <label className="form-field">
                <span>{t("waf.request.clientIp")}</span>
                <input value={form.clientIp} onChange={(event) => setForm({ ...form, clientIp: event.target.value })} placeholder="203.0.113.10" />
              </label>
              <label className="form-field">
                <span>{t("waf.request.country")}</span>
                <input value={form.country} onChange={(event) => setForm({ ...form, country: event.target.value })} placeholder="CH" maxLength={2} />
              </label>
            </div>
            <div className="waf-row">
              <label className="form-field waf-grow">
                <span>{t("waf.request.label")}</span>
                <input value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} placeholder={t("waf.request.labelHint")} />
              </label>
              <button type="button" className="icon-button waf-outline" disabled={!form.body.trim()} onClick={formatJson}>
                <Braces size={16} />
                {t("waf.request.format")}
              </button>
              <ActionButton type="submit" disabled={!policy || test.isPending} icon={<Play size={16} />}>
                {t("waf.request.test")}
              </ActionButton>
            </div>
            {error ? <Alert tone="error">{error}</Alert> : null}
            {saveError ? <Alert tone="warn">{fill(t("waf.history.notSaved"), { reason: saveError })}</Alert> : null}
          </form>

          <div className="panel">
            <h3 className="waf-panel-title">{t("waf.result.title")}</h3>
            {result && policy ? <WafResult policy={policy} policyLabel={policyName(stored)} result={result} /> : <p className="muted">{t("waf.result.empty")}</p>}
          </div>
        </div>
      )}

      {stored ? (
        <WafHistory
          entries={history.data ?? []}
          loading={history.isPending}
          error={history.error?.message ?? purge.error?.message ?? rerun.error?.message ?? ""}
          onOpen={(entry) => {
            load(entry.request, entry.label);
            if (policy) setResult(runTest(entry.request, policy, { host: entry.host }));
          }}
          onPurge={(days) => setDialog({ purgeDays: days })}
          onRerun={() => rerun.mutate()}
          rerunning={rerun.isPending}
          rerunReport={rerunReport}
        />
      ) : null}

      {dialog === "import" ? (
        <ImportPolicyDialog
          onClose={() => setDialog(null)}
          onImported={async (imported: StoredPolicy) => {
            await wafStore.savePolicy(imported);
            setActiveId(imported.id);
            if (imported.site) setHost(imported.site);
            setDialog(null);
            void refresh();
          }}
        />
      ) : null}
      {dialog === "curl" ? (
        <CurlDialog
          onClose={() => setDialog(null)}
          onParsed={(parsedRequest) => {
            load(parsedRequest);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "compare" && stored ? <ComparePoliciesDialog activeId={stored.id} policies={list} onClose={() => setDialog(null)} /> : null}
      {dialog && typeof dialog === "object" ? (
        <ConfirmDialog
          title={t("waf.history.purge")}
          message={fill(t("waf.history.purgeConfirm"), { count: oldEntries(dialog.purgeDays).length, days: dialog.purgeDays })}
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            purge.mutate(dialog.purgeDays);
            setDialog(null);
          }}
        />
      ) : null}
      {dialog === "delete" && stored ? (
        <ConfirmDialog
          title={t("waf.policy.delete")}
          message={fill(t("waf.policy.deleteConfirm"), { name: policyName(stored) })}
          onCancel={() => setDialog(null)}
          onConfirm={async () => {
            await wafStore.deletePolicy(stored.id);
            setActiveId("");
            setDialog(null);
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

/** How the policy's custom rules relate to this host, for the summary line. */
function customCounts(policy: Policy, host: string) {
  const counts = { evaluate: 0, disabled: 0, rateLimit: 0, otherHost: 0, clientDependent: 0 };
  for (const rule of policy.customRules) {
    const hostCondition = rule.conditions.find((condition) => condition.variable.startsWith("RequestHeader") && condition.selector?.toLowerCase() === "host" && !condition.negate);
    if (!rule.enabled) counts.disabled++;
    else if (rule.type === "RateLimitRule") counts.rateLimit++;
    else if (host && hostCondition && !hostCondition.values.some((value) => matchesHost(hostCondition.operator, host, value))) counts.otherHost++;
    else if (rule.conditions.some((condition) => condition.targets.some((target) => target.variable === "RemoteAddr" || target.variable === "SocketAddr"))) counts.clientDependent++;
    else counts.evaluate++;
  }
  return counts;
}

function matchesHost(operator: string, host: string, value: string) {
  const a = host.toLowerCase();
  const b = value.toLowerCase();
  if (operator === "Contains") return a.includes(b);
  if (operator === "EndsWith") return a.endsWith(b);
  if (operator === "BeginsWith") return a.startsWith(b);
  if (operator === "RegEx") {
    try {
      return new RegExp(value, "i").test(host);
    } catch {
      return false;
    }
  }
  if (operator === "Any") return true;
  return a === b;
}

function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
