import { Check, ChevronRight, Copy, Wand2 } from "lucide-react";
import { useState } from "react";
import { useT } from "../../lib/i18n/LocalizationProvider";
import type { TranslationKey } from "../../lib/i18n/dictionary";
import { exclusionJson, exclusionVariable, scoreWithout, type CustomOutcome, type RuleHit, type TestResult } from "./engine";
import { describeExclusion, type Policy } from "./policy";

const VERDICT_CLASS = { block: "waf-verdict-block", pass: "waf-verdict-pass", log: "waf-verdict-log", allow: "waf-verdict-pass" } as const;

// The right-hand side of the tester: verdict, the managed rules that matched with what-if and exclusions to copy,
// the custom rules, and what the tester could not judge.
export function WafResult({ policy, policyLabel, result }: { policy: Policy; policyLabel: string; result: TestResult }) {
  const { t } = useT();
  const [fixes, setFixes] = useState(false);
  const active = result.hits.filter((hit) => hit.state === "active");
  const inactive = result.hits.filter((hit) => hit.state !== "active");
  const fixable = active.filter((hit) => exclusionVariable(hit.kind, policy));
  const fixedScore = scoreWithout(result, fixable);
  const unfixable = active.filter((hit) => !exclusionVariable(hit.kind, policy) && (hit.action === "AnomalyScoring" || hit.action.toLowerCase() === "block"));
  const shown = result.custom.filter((outcome) => !["noMatch", "otherHost", "notReached", "disabled"].includes(outcome.status));
  const count = (status: CustomOutcome["status"]) => result.custom.filter((outcome) => outcome.status === status).length;

  return (
    <div className="waf-result">
      <div className="waf-verdict-row">
        <span className={`waf-verdict ${VERDICT_CLASS[result.verdict]}`}>{t(`waf.verdict.${result.verdict}` as TranslationKey)}</span>
        <span className="muted">
          {fill(t("waf.result.score"), { score: result.score, threshold: result.threshold })} · {t("waf.result.confidence")} <strong>{t(`waf.confidence.${result.confidence}` as TranslationKey)}</strong> · {policyLabel}
        </span>
      </div>
      <p className="muted">{t(`waf.response.${result.verdict}` as TranslationKey)}</p>
      {result.decidedBy === "custom" ? <p className="muted">{fill(t("waf.result.byCustom"), { rule: result.decidingRule ?? "" })}</p> : null}

      <div className="waf-section-head">
        <h4>{t("waf.result.managed")}</h4>
        {fixable.length ? (
          <button type="button" className="icon-button waf-small-button" onClick={() => setFixes(!fixes)}>
            <Wand2 size={14} />
            {t("waf.result.tryFixes")}
          </button>
        ) : null}
      </div>
      {fixes && fixable.length ? (
        <div className="waf-fix">
          <p>
            {fill(t("waf.result.fixSummary"), { count: fixable.length, score: fixedScore })}{" "}
            <strong className={fixedScore >= result.threshold || unfixable.length ? "waf-text-block" : "waf-text-pass"}>
              {fixedScore >= result.threshold || unfixable.length ? t("waf.whatIf.stillBlocked") : t("waf.whatIf.wouldPass")}
            </strong>
          </p>
          <pre className="waf-code">{exclusionJson(fixable, policy)}</pre>
          <CopyButton text={exclusionJson(fixable, policy)} label={t("waf.result.copyAll")} />
        </div>
      ) : null}
      {active.length ? (
        <div className="table-shell waf-table">
          <table>
            <thead>
              <tr>
                <th>{t("waf.col.rule")}</th>
                <th>{t("waf.col.message")}</th>
                <th>{t("waf.col.field")}</th>
                <th>{t("waf.col.score")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {active.map((hit) => (
                <HitRow key={`${hit.ruleId}|${hit.field}`} hit={hit} policy={policy} result={result} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">{t("waf.result.noManaged")}</p>
      )}

      <h4>{t("waf.result.custom")}</h4>
      {shown.length ? (
        <ul className="waf-custom-list">
          {shown.map((outcome) => (
            <li key={outcome.rule.name}>
              <span className={`waf-tag waf-tag-${outcome.status}`}>{t(`waf.custom.${outcome.status}` as TranslationKey)}</span>
              <strong>{outcome.rule.priority}</strong> {outcome.rule.name} → {outcome.rule.action}
              {outcome.status === "ambiguous" ? (
                <p className="muted">
                  {fill(t("waf.custom.ambiguousHint"), {
                    sensitive: outcome.matchedSensitive ? t("waf.custom.matches") : t("waf.custom.noMatches"),
                    insensitive: outcome.matchedInsensitive ? t("waf.custom.matches") : t("waf.custom.noMatches")
                  })}
                </p>
              ) : outcome.status === "clientDependent" ? (
                <p className="muted">{t("waf.custom.clientHint")}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="muted">
        {fill(t("waf.custom.summary"), { noMatch: count("noMatch"), otherHost: count("otherHost"), host: result.host, disabled: count("disabled"), notReached: count("notReached") })}
      </p>

      <details className="waf-notes">
        <summary>
          <ChevronRight size={14} />
          {t("waf.result.notes")}
        </summary>
        <ul>
          {result.notes.map((note) => (
            <li key={note.code}>{fill(t(`waf.note.${note.code}` as TranslationKey), note.values ?? {})}</li>
          ))}
          {inactive.map((hit) => (
            <li key={`${hit.ruleId}|${hit.field}`}>
              {fill(t(hit.state === "disabled" ? "waf.note.disabledHit" : "waf.note.excludedHit"), {
                rule: hit.ruleId,
                field: hit.field,
                exclusion: hit.excludedBy ? describeExclusion(hit.excludedBy) : ""
              })}
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function HitRow({ hit, policy, result }: { hit: RuleHit; policy: Policy; result: TestResult }) {
  const { t } = useT();
  const variable = exclusionVariable(hit.kind, policy);
  const scoring = hit.action === "AnomalyScoring";
  const left = scoreWithout(result, result.hits.filter((each) => each.ruleId === hit.ruleId && each.field === hit.field));
  const stillBlocked = left >= result.threshold || result.hits.some((each) => each !== hit && each.state === "active" && each.action.toLowerCase() === "block");
  return (
    <>
      <tr>
        <td>
          <strong>{hit.ruleId}</strong>
          <div className="muted waf-small">{hit.group}</div>
        </td>
        <td className="waf-small">{hit.message}</td>
        <td className="waf-field">
          <code>{hit.field}</code>
          <div className="waf-matched">{hit.value}</div>
          {variable ? <div className="muted waf-small">Azure: {variable} = {hit.name}</div> : null}
        </td>
        <td>
          <span className="waf-small">{hit.severity}</span>
          <div>{scoring ? hit.score : hit.action}</div>
        </td>
        <td>{variable ? <CopyButton text={exclusionJson([hit], policy)} label={t("waf.result.copyExclusion")} /> : null}</td>
      </tr>
      {variable && hit.action !== "Log" ? (
        <tr className="waf-whatif">
          <td colSpan={5}>
            {fill(t("waf.whatIf.line"), { field: hit.name, rule: hit.ruleId, before: result.score, after: left })}{" "}
            <strong className={stillBlocked ? "waf-text-block" : "waf-text-pass"}>{stillBlocked ? t("waf.whatIf.stillBlocked") : t("waf.whatIf.wouldPass")}</strong>
          </td>
        </tr>
      ) : null}
    </>
  );
}

export function CopyButton({ label, text }: { label: string; text: string }) {
  const { t } = useT();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="icon-button waf-small-button"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
      {copied ? t("waf.copied") : label}
    </button>
  );
}

function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
