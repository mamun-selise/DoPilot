import { useMutation } from "@tanstack/react-query";
import { ArrowRight, Clapperboard, ExternalLink, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useT } from "../../lib/i18n/LocalizationProvider";
import { ActionButton } from "../../shared/ui/ActionButton";
import { Alert } from "../../shared/ui/Alert";
import { EmptyState } from "../../shared/ui/EmptyState";
import { ErrorState } from "../../shared/ui/ErrorState";
import { PageHeader } from "../../shared/ui/PageHeader";
import { Skeleton } from "../../shared/ui/Skeleton";
import { StatusPill } from "../../shared/ui/StatusPill";
import { AddRepositoryButton, RepoPicker, useRepoSelection } from "../pullRequests/RepoPicker";
import { usePullRequestHub } from "../pullRequests/usePullRequests";
import type { HubStatus } from "../runners/useRunners";
import { WhatsNewPlayer } from "./WhatsNewPlayer";
import { buildScenes, cleanTitle, KIND_COLOR, type VideoText, type WhatsNew, type WhatsNewItem } from "./whatsNewVideo";

const hubTone: Record<HubStatus, "good" | "warn" | "neutral"> = {
  online: "good",
  connecting: "neutral",
  reconnecting: "warn",
  offline: "warn",
  unconfigured: "neutral"
};
const tagsKey = (repo: string) => `blocks-app:whats-new:${repo.toLowerCase()}`;

// Release > What's new: the production and stage tags of a code repository in, a short video of what stage has
// that production does not out. The runner compares the tags on GitHub (kora 0.2.14+); the video is drawn here.
export function WhatsNewPage() {
  const { t } = useT();
  const hub = usePullRequestHub();
  const selection = useRepoSelection(hub.repos, "code");
  const { route, selected } = selection;
  const [tags, setTags] = useState({ production: "", stage: "" });
  const compare = useMutation({
    mutationFn: async () => {
      localStorage.setItem(tagsKey(selected!.github), JSON.stringify(tags));
      return (await hub.askGitHub("WhatsNew", route!.runnerId, selected!.github, tags.production, tags.stage)).whatsNew as WhatsNew;
    }
  });

  // Each repository remembers the tags last compared.
  useEffect(() => {
    if (!selected) return;
    try {
      setTags(JSON.parse(localStorage.getItem(tagsKey(selected.github)) ?? "null") ?? { production: "", stage: "" });
    } catch {
      setTags({ production: "", stage: "" });
    }
    compare.reset();
  }, [selected?.github]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (tags.production.trim() && tags.stage.trim()) compare.mutate();
  }

  return (
    <section className="wide">
      <PageHeader
        title={t("whatsNew.title")}
        subtitle={t("whatsNew.subtitle")}
        actions={<StatusPill tone={hubTone[hub.status]}>{t(`runners.hub.${hub.status}`)}</StatusPill>}
      />

      {hub.status === "unconfigured" ? (
        <EmptyState icon={<Clapperboard size={22} />} title={t("runners.unconfigured.title")} description={t("runners.unconfigured.body")} />
      ) : hub.status === "offline" ? (
        <ErrorState message={hub.error || t("runners.offline")} onRetry={hub.retry} />
      ) : hub.status === "connecting" ? (
        <div className="panel">
          <Skeleton className="skeleton-line" />
          <Skeleton className="skeleton-line" />
        </div>
      ) : !selected || !route ? (
        <EmptyState
          icon={<Clapperboard size={22} />}
          title={t("prs.noRepos.title")}
          description={t("prs.noRepos.body")}
          action={<AddRepositoryButton hub={hub} onAdded={selection.selectRepo} />}
        />
      ) : (
        <>
          <RepoPicker hub={hub} {...selection} selected={selected} route={route} />
          <form className="panel whats-new-form" onSubmit={submit}>
            <label className="form-field">
              <span>{t("whatsNew.production")}</span>
              <input
                value={tags.production}
                onChange={(event) => setTags({ ...tags, production: event.target.value })}
                placeholder="1a2b3c4-118-v1.4.0"
                spellCheck={false}
              />
            </label>
            <ArrowRight size={18} className="whats-new-arrow" />
            <label className="form-field">
              <span>{t("whatsNew.stage")}</span>
              <input
                value={tags.stage}
                onChange={(event) => setTags({ ...tags, stage: event.target.value })}
                placeholder="9f8e7d6-131-v1.5.0"
                spellCheck={false}
              />
            </label>
            <ActionButton
              type="submit"
              disabled={!tags.production.trim() || !tags.stage.trim() || compare.isPending}
              icon={compare.isPending ? <RefreshCw size={16} className="spin" /> : <Clapperboard size={16} />}
            >
              {compare.isPending ? t("whatsNew.working") : t("whatsNew.make")}
            </ActionButton>
            <p className="muted whats-new-hint">{t("whatsNew.tagHint")}</p>
          </form>

          {compare.isError ? (
            <ErrorState message={compare.error.message} onRetry={() => compare.mutate()} />
          ) : compare.isPending ? (
            <div className="panel">
              <Skeleton className="whats-new-skeleton" />
            </div>
          ) : compare.data ? (
            <WhatsNewResult data={compare.data} />
          ) : (
            <EmptyState icon={<Clapperboard size={22} />} title={t("whatsNew.empty.title")} description={t("whatsNew.empty.body")} />
          )}
          <p className="muted prs-identity">{fill(t("whatsNew.footer"), { account: route.githubAccount ?? "?", runner: route.runnerName })}</p>
        </>
      )}
    </section>
  );
}

function WhatsNewResult({ data }: { data: WhatsNew }) {
  const { t } = useT();
  // Maintenance PRs (dependency bumps, release merges) are left out of the video unless ticked.
  const [left, setLeft] = useState<Set<number>>(() => new Set(data.items.filter((item) => item.kind === "chore").map((item) => item.number)));
  useEffect(() => setLeft(new Set(data.items.filter((item) => item.kind === "chore").map((item) => item.number))), [data]);

  const chosen = data.items.filter((item) => !left.has(item.number));
  const text: VideoText = {
    kicker: t("whatsNew.video.kicker"),
    production: t("whatsNew.video.production"),
    stage: t("whatsNew.video.stage"),
    stats: t("whatsNew.video.stats"),
    by: t("whatsNew.video.by"),
    recap: t("whatsNew.video.recap"),
    more: t("whatsNew.video.more"),
    commits: t("whatsNew.video.commits"),
    outro: t("whatsNew.video.outro"),
    next: t("whatsNew.video.next"),
    kinds: { feature: t("whatsNew.kind.feature"), fix: t("whatsNew.kind.fix"), improvement: t("whatsNew.kind.improvement"), chore: t("whatsNew.kind.chore") }
  };
  const scenes = useMemo(() => buildScenes(data, chosen, text), [data, left, t]);
  const fileName = `whats-new-${data.repo.split("/")[1]}-${data.stage.label}`.replace(/[^\w.-]+/g, "-");

  function toggle(item: WhatsNewItem) {
    const next = new Set(left);
    if (next.has(item.number)) next.delete(item.number);
    else next.add(item.number);
    setLeft(next);
  }

  return (
    <>
      {data.status === "identical" ? (
        <Alert tone="info">{t("whatsNew.identical")}</Alert>
      ) : data.status === "behind" ? (
        <Alert tone="warn">{t("whatsNew.behind")}</Alert>
      ) : data.status === "diverged" ? (
        <Alert tone="warn">{fill(t("whatsNew.diverged"), { count: data.behindBy })}</Alert>
      ) : null}

      <WhatsNewPlayer scenes={scenes} fileName={fileName} />

      <div className="chips whats-new-stats">
        <span className="chip">{fill(t("whatsNew.stat.prs"), { count: data.items.length })}</span>
        <span className="chip">{fill(t("whatsNew.stat.commits"), { count: data.totalCommits })}</span>
        <span className="chip">{fill(t("whatsNew.stat.files"), { count: data.changedFiles })}</span>
        <span className="chip">{fill(t("whatsNew.stat.authors"), { count: data.authors.length })}</span>
      </div>

      <h2 className="dashboard-heading">{t("whatsNew.items")}</h2>
      {data.items.length === 0 ? (
        <p className="muted">{t("whatsNew.noItems")}</p>
      ) : (
        <div className="table-shell">
          <table className="runners-table">
            <thead>
              <tr>
                <th>{t("whatsNew.inVideo")}</th>
                <th>{t("whatsNew.col.kind")}</th>
                <th>{t("whatsNew.col.pr")}</th>
                <th>{t("whatsNew.col.author")}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.number}>
                  <td>
                    <input type="checkbox" checked={!left.has(item.number)} onChange={() => toggle(item)} aria-label={t("whatsNew.inVideo")} />
                  </td>
                  <td>
                    <span className="whats-new-kind">
                      <span className="dash-dot" style={{ background: KIND_COLOR[item.kind] }} />
                      {t(`whatsNew.kind.${item.kind}`)}
                    </span>
                  </td>
                  <td>
                    <div className="runner-stack">
                      <a href={item.url} target="_blank" rel="noreferrer" className="pr-title">
                        #{item.number} {cleanTitle(item.title)} <ExternalLink size={12} />
                      </a>
                      {item.summary ? <span className="muted">{item.summary}</span> : null}
                    </div>
                  </td>
                  <td className="muted">{item.author ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.commits.length ? (
        <details className="panel whats-new-commits">
          <summary>{fill(t("whatsNew.commits"), { count: data.commits.length })}</summary>
          <ul>
            {data.commits.map((commit) => (
              <li key={commit.sha}>
                <span className="mono-sm">{commit.sha.slice(0, 7)}</span> {commit.title} <span className="muted">{commit.author ?? ""}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

// t() has no parameters, so translated strings carry {name} placeholders filled here.
function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
