import { FileUp } from "lucide-react";
import { useMemo, useState } from "react";
import { useT } from "../../lib/i18n/LocalizationProvider";
import type { TranslationKey } from "../../lib/i18n/dictionary";
import { ActionButton } from "../../shared/ui/ActionButton";
import { Alert } from "../../shared/ui/Alert";
import { Modal } from "../../shared/ui/Modal";
import { comparePolicies, readPolicy, shortSha, type StoredPolicy } from "./policy";
import { parseCurl, type TestRequest } from "./request";
import { newId } from "./store";

/** Paste or pick an exported WAF policy and name it (environment and commit), then keep it in the browser. */
export function ImportPolicyDialog({ onClose, onImported }: { onClose: () => void; onImported: (policy: StoredPolicy) => void }) {
  const { t } = useT();
  const [text, setText] = useState("");
  const [label, setLabel] = useState("prod");
  const [commit, setCommit] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    setError("");
    setBusy(true);
    try {
      const raw = JSON.parse(text) as unknown;
      readPolicy(raw); // refuse anything that is not a WAF policy
      onImported({ id: newId(), label: label.trim() || "policy", commit: commit.trim(), sha: await shortSha(text.trim()), importedAt: new Date().toISOString(), raw });
    } catch (failure) {
      setError(failure instanceof SyntaxError ? t("waf.import.badJson") : (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={t("waf.import.title")} onClose={onClose} className="waf-modal">
      <p>{t("waf.import.body")}</p>
      <div className="form-grid">
        <label className="form-field">
          <span>{t("waf.import.label")}</span>
          <input value={label} onChange={(event) => setLabel(event.target.value)} placeholder="prod" />
        </label>
        <label className="form-field">
          <span>{t("waf.import.commit")}</span>
          <input value={commit} onChange={(event) => setCommit(event.target.value)} placeholder="a53e2d4" />
        </label>
      </div>
      <label className="form-field">
        <span>{t("waf.import.json")}</span>
        <textarea className="waf-mono" rows={12} value={text} onChange={(event) => setText(event.target.value)} placeholder='{ "name": "...", "properties": { "policySettings": ..., "customRules": ..., "managedRules": ... } }' />
      </label>
      <label className="icon-button waf-file-button">
        <FileUp size={16} />
        {t("waf.import.file")}
        <input type="file" accept=".json,application/json" hidden onChange={async (event) => setText((await event.target.files?.[0]?.text()) ?? text)} />
      </label>
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="modal-actions">
        <button type="button" className="icon-button" onClick={onClose}>
          {t("common.cancel")}
        </button>
        <ActionButton type="button" disabled={!text.trim() || busy} onClick={save}>
          {t("waf.import.save")}
        </ActionButton>
      </div>
    </Modal>
  );
}

export function CurlDialog({ onClose, onParsed }: { onClose: () => void; onParsed: (request: TestRequest) => void }) {
  const { t } = useT();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  function parse() {
    try {
      onParsed(parseCurl(text));
    } catch (failure) {
      setError((failure as Error).message);
    }
  }
  return (
    <Modal title={t("waf.curl.title")} onClose={onClose} className="waf-modal">
      <p>{t("waf.curl.body")}</p>
      <textarea className="waf-mono waf-textarea" rows={12} autoFocus value={text} onChange={(event) => setText(event.target.value)} placeholder="curl 'https://app.example.com/api/...' -H 'content-type: application/json' --data-raw '{...}'" />
      {error ? <Alert tone="error">{error}</Alert> : null}
      <div className="modal-actions">
        <button type="button" className="icon-button" onClick={onClose}>
          {t("common.cancel")}
        </button>
        <ActionButton type="button" disabled={!text.trim()} onClick={parse}>
          {t("waf.curl.use")}
        </ActionButton>
      </div>
    </Modal>
  );
}

export function ComparePoliciesDialog({ activeId, onClose, policies }: { activeId: string; onClose: () => void; policies: StoredPolicy[] }) {
  const { t } = useT();
  const [beforeId, setBeforeId] = useState(policies.find((policy) => policy.id !== activeId)?.id ?? activeId);
  const [afterId, setAfterId] = useState(activeId);
  const changes = useMemo(() => {
    const before = policies.find((policy) => policy.id === beforeId);
    const after = policies.find((policy) => policy.id === afterId);
    try {
      return before && after ? comparePolicies(readPolicy(before.raw), readPolicy(after.raw)) : [];
    } catch {
      return [];
    }
  }, [beforeId, afterId, policies]);
  const areas = [...new Set(changes.map((change) => change.area))];

  return (
    <Modal title={t("waf.compare.title")} onClose={onClose} className="waf-modal">
      <div className="form-grid">
        <PolicySelect label={t("waf.compare.before")} value={beforeId} onChange={setBeforeId} policies={policies} />
        <PolicySelect label={t("waf.compare.after")} value={afterId} onChange={setAfterId} policies={policies} />
      </div>
      {beforeId === afterId ? (
        <Alert tone="info">{t("waf.compare.same")}</Alert>
      ) : !changes.length ? (
        <Alert tone="info">{t("waf.compare.none")}</Alert>
      ) : (
        <div className="waf-compare">
          {areas.map((area) => (
            <div key={area}>
              <h4>{t(`waf.compare.area.${area}` as TranslationKey)}</h4>
              <ul>
                {changes
                  .filter((change) => change.area === area)
                  .map((change, index) => (
                    <li key={index}>
                      <span className={`waf-tag waf-tag-${change.change}`}>{t(`waf.compare.${change.change}` as TranslationKey)}</span> {change.text}
                    </li>
                  ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function PolicySelect({ label, onChange, policies, value }: { label: string; onChange: (id: string) => void; policies: StoredPolicy[]; value: string }) {
  return (
    <label className="form-field">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {policies.map((policy) => (
          <option key={policy.id} value={policy.id}>
            {policyName(policy)}
          </option>
        ))}
      </select>
    </label>
  );
}

export const policyName = (policy: StoredPolicy) =>
  [policy.label, policy.importedAt.slice(0, 10), policy.commit, `sha ${policy.sha}`].filter(Boolean).join(" · ");
