import { RefreshCw, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { useT } from "../../lib/i18n/LocalizationProvider";
import type { TranslationKey } from "../../lib/i18n/dictionary";
import { Alert } from "../../shared/ui/Alert";
import { Skeleton } from "../../shared/ui/Skeleton";
import { GROUPS } from "./signatures";
import type { HistoryEntry } from "./store";

const VERDICTS = ["block", "pass", "log", "allow"] as const;

// Every test of the team, newest first, filterable; a row loads back into the form. Re-run checks them all against
// the active policy (after a policy change), purge drops old ones for everyone.
export function WafHistory({
  entries,
  error,
  loading,
  onOpen,
  onPurge,
  onRerun,
  rerunning,
  rerunReport
}: {
  entries: HistoryEntry[];
  error: string;
  loading: boolean;
  onOpen: (entry: HistoryEntry) => void;
  onPurge: (days: number) => void;
  onRerun: () => void;
  rerunning: boolean;
  rerunReport: string;
}) {
  const { t } = useT();
  const [filters, setFilters] = useState({ group: "", verdict: "", endpoint: "", policy: "", from: "", to: "", text: "" });
  const [days, setDays] = useState(30);
  const set = (key: keyof typeof filters) => (event: { target: { value: string } }) => setFilters({ ...filters, [key]: event.target.value });
  const endpoints = useMemo(() => [...new Set(entries.map((entry) => entry.path))].sort(), [entries]);
  // Policies are named as they were when tested: each teammate imports their own copies.
  const policyLabels = useMemo(() => [...new Set(entries.map((entry) => entry.policyLabel))].sort(), [entries]);
  const shown = entries.filter((entry) => {
    const day = entry.at.slice(0, 10);
    const text = filters.text.trim().toLowerCase();
    return (
      (!filters.group || entry.groups.includes(filters.group)) &&
      (!filters.verdict || entry.verdict === filters.verdict) &&
      (!filters.endpoint || entry.path === filters.endpoint) &&
      (!filters.policy || entry.policyLabel === filters.policy) &&
      (!filters.from || day >= filters.from) &&
      (!filters.to || day <= filters.to) &&
      (!text || `${entry.path} ${entry.label} ${entry.testedBy} ${entry.request.body} ${entry.rules.join(" ")}`.toLowerCase().includes(text))
    );
  });

  return (
    <div className="panel waf-history">
      <h3 className="waf-panel-title">{t("waf.history.title")}</h3>
      <div className="waf-filters">
        <label className="form-field">
          <span>{t("waf.history.family")}</span>
          <select value={filters.group} onChange={set("group")}>
            <option value="">{t("waf.history.any")}</option>
            {GROUPS.map((group) => (
              <option key={group}>{group}</option>
            ))}
          </select>
        </label>
        <label className="form-field">
          <span>{t("waf.history.verdict")}</span>
          <select value={filters.verdict} onChange={set("verdict")}>
            <option value="">{t("waf.history.any")}</option>
            {VERDICTS.map((verdict) => (
              <option key={verdict} value={verdict}>
                {t(`waf.verdictShort.${verdict}` as TranslationKey)}
              </option>
            ))}
          </select>
        </label>
        <label className="form-field">
          <span>{t("waf.history.endpoint")}</span>
          <select value={filters.endpoint} onChange={set("endpoint")}>
            <option value="">{t("waf.history.any")}</option>
            {endpoints.map((path) => (
              <option key={path}>{path}</option>
            ))}
          </select>
        </label>
        <label className="form-field">
          <span>{t("waf.history.policy")}</span>
          <select value={filters.policy} onChange={set("policy")}>
            <option value="">{t("waf.history.any")}</option>
            {policyLabels.map((label) => (
              <option key={label}>{label}</option>
            ))}
          </select>
        </label>
        <label className="form-field">
          <span>{t("waf.history.from")}</span>
          <input type="date" value={filters.from} onChange={set("from")} />
        </label>
        <label className="form-field">
          <span>{t("waf.history.to")}</span>
          <input type="date" value={filters.to} onChange={set("to")} />
        </label>
        <label className="form-field waf-search">
          <span>{t("waf.history.search")}</span>
          <input value={filters.text} onChange={set("text")} placeholder={t("waf.history.searchHint")} />
        </label>
      </div>

      {error ? <Alert tone="error">{error}</Alert> : null}
      {loading ? (
        <Skeleton className="skeleton-line" />
      ) : shown.length ? (
        <div className="table-shell waf-table">
          <table>
            <thead>
              <tr>
                <th>{t("waf.history.time")}</th>
                <th>{t("waf.history.method")}</th>
                <th>{t("waf.history.endpoint")}</th>
                <th>{t("waf.history.verdict")}</th>
                <th>{t("waf.col.score")}</th>
                <th>{t("waf.history.rules")}</th>
                <th>{t("waf.history.labelBody")}</th>
                <th>{t("waf.history.by")}</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, 200).map((entry) => (
                <tr key={entry.id} className="waf-history-row" onClick={() => onOpen(entry)} title={t("waf.history.open")}>
                  <td className="waf-small">{entry.at.slice(0, 16).replace("T", " ")}</td>
                  <td>{entry.request.method}</td>
                  <td className="waf-small waf-break">{entry.path}</td>
                  <td>
                    <span className={`waf-tag waf-tag-${entry.verdict}`}>{t(`waf.verdictShort.${entry.verdict}` as TranslationKey)}</span>
                  </td>
                  <td>{entry.score}</td>
                  <td>
                    <div className="waf-rule-chips">
                      {entry.rules.slice(0, 4).map((rule) => (
                        <span key={rule} className="chip">
                          {rule}
                        </span>
                      ))}
                      {entry.rules.length > 4 ? <span className="muted">+{entry.rules.length - 4}</span> : null}
                    </div>
                  </td>
                  <td className="waf-small waf-break">{entry.label || entry.request.body.slice(0, 120)}</td>
                  <td className="waf-small">{entry.testedBy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">{entries.length ? t("waf.history.noMatch") : t("waf.history.empty")}</p>
      )}

      <div className="waf-history-actions">
        <button type="button" className="icon-button" disabled={!entries.length || rerunning} onClick={onRerun}>
          <RefreshCw size={16} className={rerunning ? "spin" : undefined} />
          {t("waf.history.rerun")}
        </button>
        {rerunReport ? <span className="muted">{rerunReport}</span> : null}
        <span className="waf-purge">
          {t("waf.history.purgeBefore")}
          <input type="number" min={1} value={days} onChange={(event) => setDays(Math.max(1, Number(event.target.value) || 1))} />
          {t("waf.history.days")}
          <button type="button" className="icon-button" disabled={!entries.length} onClick={() => onPurge(days)}>
            <Trash2 size={16} />
            {t("waf.history.purge")}
          </button>
        </span>
      </div>
      <p className="muted waf-small">{t("waf.history.masked")}</p>
    </div>
  );
}
