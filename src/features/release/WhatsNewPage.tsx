import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, ArrowRight, Clapperboard, ExternalLink, FileText, RefreshCw } from "lucide-react";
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
import { downloadReleaseNotes, type NotesText } from "./whatsNewPdf";
import { buildScenes, cleanTitle, KIND_COLOR, type VideoText, type WhatsNew, type WhatsNewItem } from "./whatsNewVideo";

const hubTone: Record<HubStatus, "good" | "warn" | "neutral"> = {
  online: "good",
  connecting: "neutral",
  reconnecting: "warn",
  offline: "warn",
  unconfigured: "neutral"
};
const tagsKey = (repo: string) => `blocks-app:whats-new:${repo.toLowerCase()}`;
type RepoTag = { name: string; sha: string | null; date: string | null };

// Release > What's new: the production and stage tags of a code repository in, a short video of what stage has
// that production does not out. The runner compares the tags on GitHub (kora 0.2.14+, tag lists 0.2.15+); the video is drawn here.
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

  // The tag dropdowns; runners older than kora 0.2.15 cannot list tags, so the fields stay free text there.
  const repoTags = useQuery({
    queryKey: ["repo-tags", route?.runnerId, selected?.github],
    queryFn: async () => (await hub.askGitHub("RepositoryTags", route!.runnerId, selected!.github)).tags as RepoTag[],
    enabled: hub.status === "online" && Boolean(route && selected),
    retry: false,
    staleTime: 60_000
  });
  const tagList = repoTags.data?.length ? repoTags.data : null;
  const freeText = repoTags.isError || (repoTags.isSuccess && !tagList);

  // With nothing remembered for the repository, stage starts at the newest tag and production at the one before.
  useEffect(() => {
    const [newest, previous] = tagList ?? [];
    if (!newest) return;
    setTags((current) => (current.production || current.stage ? current : { production: (previous ?? newest).name, stage: newest.name }));
  }, [tagList]);

  // Plain-language check of the two picks before anything is compared: same tag, or production newer than stage.
  const production = tags.production.trim();
  const stage = tags.stage.trim();
  const order = (name: string) => tagList?.findIndex((tag) => tag.name === name) ?? -1; // 0 is the newest
  const problem =
    !production || !stage ? null : production === stage ? "same" : order(production) >= 0 && order(stage) > order(production) ? "swapped" : null;

  // Release notes reuse the comparison on screen when it is for the same two tags, and compare first otherwise.
  const notes = useMutation({
    mutationFn: async () => {
      const current = compare.data?.production.input === production && compare.data.stage.input === stage ? compare.data : null;
      const data = current ?? (await compare.mutateAsync());
      await downloadReleaseNotes(data, notesText(data, t), `release-notes-${data.repo.split("/")[1]}-${data.stage.label}`.replace(/[^\w.-]+/g, "-"));
    }
  });
  const busy = compare.isPending || notes.isPending;
  const canCompare = Boolean(production && stage) && problem !== "same";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (production && stage && problem !== "same") compare.mutate();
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
            <TagField
              step={1}
              label={t("whatsNew.production")}
              help={t("whatsNew.productionHelp")}
              value={tags.production}
              onChange={(production) => setTags({ ...tags, production })}
              tags={tagList}
              loading={repoTags.isPending && !freeText}
              placeholder="v1.4.0"
            />
            <button
              type="button"
              className="icon-button whats-new-swap"
              onClick={() => setTags({ production: tags.stage, stage: tags.production })}
              title={t("whatsNew.swap")}
              aria-label={t("whatsNew.swap")}
            >
              <ArrowLeftRight size={16} />
            </button>
            <TagField
              step={2}
              label={t("whatsNew.stage")}
              help={t("whatsNew.stageHelp")}
              value={tags.stage}
              onChange={(stage) => setTags({ ...tags, stage })}
              tags={tagList}
              loading={repoTags.isPending && !freeText}
              placeholder="v1.5.0"
            />
            <div className="whats-new-actions">
              <ActionButton
                type="submit"
                disabled={!canCompare || busy}
                icon={compare.isPending && !notes.isPending ? <RefreshCw size={16} className="spin" /> : <Clapperboard size={16} />}
              >
                {compare.isPending && !notes.isPending ? t("whatsNew.working") : t("whatsNew.make")}
              </ActionButton>
              <ActionButton
                type="button"
                disabled={!canCompare || busy}
                onClick={() => notes.mutate()}
                icon={notes.isPending ? <RefreshCw size={16} className="spin" /> : <FileText size={16} />}
              >
                {notes.isPending ? t("whatsNew.notesWorking") : t("whatsNew.notes")}
              </ActionButton>
            </div>
            <div className="whats-new-summary">
              {problem === "same" ? (
                <Alert tone="warn">{t("whatsNew.same")}</Alert>
              ) : problem === "swapped" ? (
                <Alert tone="warn">{fill(t("whatsNew.swapped"), { production, stage })}</Alert>
              ) : production && stage ? (
                <p className="whats-new-plan">
                  {t("whatsNew.planBefore")} <strong>{stage}</strong> <ArrowRight size={14} /> {t("whatsNew.planMiddle")} <strong>{production}</strong>
                </p>
              ) : null}
              {!tagList ? <p className="muted">{t("whatsNew.tagHint")}</p> : null}
              {notes.isError && !compare.isError ? <Alert tone="error">{notes.error.message}</Alert> : null}
            </div>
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

// A numbered, explained dropdown of the repository's tags, or a text field when the runner cannot list them.
function TagField({
  help,
  label,
  loading,
  onChange,
  placeholder,
  step,
  tags,
  value
}: {
  help: string;
  label: string;
  loading: boolean;
  onChange: (value: string) => void;
  placeholder: string;
  step: number;
  tags: RepoTag[] | null;
  value: string;
}) {
  const { t } = useT();
  const heading = (
    <>
      <span className="whats-new-label">
        <b className="whats-new-step">{step}</b>
        {label}
      </span>
      <small className="muted">{help}</small>
    </>
  );
  if (!tags && !loading) {
    return (
      <label className="form-field whats-new-field">
        {heading}
        <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} spellCheck={false} />
      </label>
    );
  }
  // A tag compared before but no longer among the newest stays choosable.
  const kept = value && tags && !tags.some((tag) => tag.name === value);
  return (
    <label className="form-field whats-new-field">
      {heading}
      <select value={value} onChange={(event) => onChange(event.target.value)} disabled={loading}>
        {loading ? <option value={value}>{t("whatsNew.loadingTags")}</option> : null}
        {!loading && !value ? <option value="">{t("whatsNew.pickTag")}</option> : null}
        {kept ? <option value={value}>{value}</option> : null}
        {tags?.map((tag, index) => (
          <option key={tag.name} value={tag.name}>
            {tag.name}
            {tag.date ? `  —  ${ago(tag.date)}` : ""}
            {index === 0 ? `  (${t("whatsNew.newest")})` : ""}
          </option>
        ))}
      </select>
    </label>
  );
}

// "5 hours ago", like GitHub's tag list.
function ago(date: string) {
  const seconds = (new Date(date).getTime() - Date.now()) / 1000;
  const units: [Intl.RelativeTimeFormatUnit, number][] = [["year", 31_536_000], ["month", 2_592_000], ["day", 86_400], ["hour", 3_600], ["minute", 60]];
  const [unit, size] = units.find(([, size]) => Math.abs(seconds) >= size) ?? ["minute", 60];
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(Math.round(seconds / size), unit);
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

// Everything the release notes PDF prints, translated.
function notesText(data: WhatsNew, t: ReturnType<typeof useT>["t"]): NotesText {
  return {
    title: t("whatsNew.pdf.title"),
    production: t("whatsNew.video.production"),
    stage: t("whatsNew.video.stage"),
    generated: t("whatsNew.pdf.generated"),
    stats: t("whatsNew.pdf.stats"),
    by: t("whatsNew.video.by"),
    merged: t("whatsNew.pdf.merged"),
    commits: t("whatsNew.commits"),
    none: t("whatsNew.noItems"),
    page: t("whatsNew.pdf.page"),
    status:
      data.status === "identical"
        ? t("whatsNew.identical")
        : data.status === "behind"
          ? t("whatsNew.behind")
          : data.status === "diverged"
            ? fill(t("whatsNew.pdf.diverged"), { count: data.behindBy })
            : null,
    kinds: { feature: t("whatsNew.kind.feature"), fix: t("whatsNew.kind.fix"), improvement: t("whatsNew.kind.improvement"), chore: t("whatsNew.kind.chore") }
  };
}

// t() has no parameters, so translated strings carry {name} placeholders filled here.
function fill(text: string, values: Record<string, string | number>) {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
