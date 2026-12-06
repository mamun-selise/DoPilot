// Release > What's new: what stage has that production does not, for a code repository. The two tags are image tags
// (<sha>-<build>-v<version>, or a whole registry/name:tag line), git tags, branches or commit SHAs; the commits between
// them are compared on GitHub and the pull requests they came in with are read in one GraphQL call.
import { parseImage } from "./environments.js";
import { gh } from "./github.js";

const MAX_PRS = 100; // one GraphQL call
const SUMMARY = 240; // characters of a PR description kept for the video
const MAX_TAGS = 100; // one GraphQL page

// request: { production, stage }
export async function whatsNew(repo, request) {
  const base = ref(request?.production, "production");
  const head = ref(request?.stage, "stage");
  let compare;
  try {
    compare = JSON.parse(await gh(["api", `repos/${repo}/compare/${encodeURIComponent(base.ref)}...${encodeURIComponent(head.ref)}?per_page=250`]));
  } catch (error) {
    if (/not found|404|no common ancestor/i.test(error.message))
      throw new Error(`GitHub cannot compare ${base.ref} with ${head.ref} in ${repo}. Check both tags belong to this repository.`);
    throw error;
  }

  const commits = (compare.commits ?? []).map((commit) => ({
    sha: commit.sha,
    message: commit.commit?.message ?? "",
    author: commit.author?.login ?? commit.commit?.author?.name ?? null,
    date: commit.commit?.author?.date ?? null,
    merge: (commit.parents ?? []).length > 1
  }));
  // Merge commits name their PR ("Merge pull request #12 from ..."), squash merges end their first line with "(#12)".
  const byCommit = new Map(commits.map((commit) => [commit.sha, prNumber(commit.message)]));
  const numbers = [...new Set([...byCommit.values()].filter(Boolean))].slice(0, MAX_PRS);
  const pullRequests = await readPullRequests(repo, numbers);

  const items = pullRequests
    .map((pr) => ({
      number: pr.number,
      title: pr.title,
      url: pr.url,
      author: pr.author?.login ?? null,
      mergedAt: pr.mergedAt ?? null,
      base: pr.baseRefName,
      head: pr.headRefName,
      labels: (pr.labels?.nodes ?? []).map((label) => label.name),
      additions: pr.additions ?? 0,
      deletions: pr.deletions ?? 0,
      changedFiles: pr.changedFiles ?? 0,
      summary: summarize(pr.body ?? ""),
      kind: kind(pr)
    }))
    // A release PR (dev into main) carries the feature PRs already listed; keep it last.
    .sort((a, b) => Number(isRelease(a)) - Number(isRelease(b)) || (b.mergedAt ?? "").localeCompare(a.mergedAt ?? ""));

  return {
    repo,
    production: { ...base, sha: compare.base_commit?.sha ?? null },
    stage: { ...head, sha: commits.at(-1)?.sha ?? null },
    status: compare.status, // ahead | behind | diverged | identical
    aheadBy: compare.ahead_by ?? commits.length,
    behindBy: compare.behind_by ?? 0,
    totalCommits: compare.total_commits ?? commits.length,
    changedFiles: (compare.files ?? []).length,
    items,
    // Commits that came in without a pull request (pushed straight to the branch).
    commits: commits
      .filter((commit) => !commit.merge && !byCommit.get(commit.sha))
      .map((commit) => ({ sha: commit.sha, title: commit.message.split("\n")[0], author: commit.author, date: commit.date }))
      .reverse(),
    authors: [...new Set([...items.map((item) => item.author), ...commits.map((commit) => commit.author)].filter(Boolean))]
  };
}

// The repository's git tags for the two dropdowns, newest commit first (a name sort puts v1.99 above v1.571).
export async function tags(repo) {
  const [owner, name] = repo.split("/");
  const commit = "... on Commit { oid committedDate }";
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
    refs(refPrefix: "refs/tags/", first: ${MAX_TAGS}, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) {
      nodes { name target { ${commit} ... on Tag { target { ${commit} } } } } } } }`;
  const answer = JSON.parse(await gh(["api", "graphql", "--input", "-"], { input: JSON.stringify({ query, variables: { owner, name } }) }));
  return (answer.data?.repository?.refs?.nodes ?? []).map((tag) => {
    const target = tag.target?.oid ? tag.target : tag.target?.target; // annotated tags point at a Tag object
    return { name: tag.name, sha: target?.oid ?? null, date: target?.committedDate ?? null };
  });
}

// What to compare: the commit an image tag was built from, else the text as a git ref.
function ref(value, name) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`Enter the ${name} tag.`);
  if (!/^[\w./:@+-]+$/.test(text) || text.includes("..")) throw new Error(`"${text}" is not a tag, branch or commit.`);
  const image = parseImage(text); // a registry/name:tag line or the bare tag
  const label = image.version ?? (image.build ? `build ${image.build}` : null);
  if (image.sha) return { input: text, ref: image.sha, label: label ?? image.sha.slice(0, 7), build: image.build, version: image.version };
  return { input: text, ref: text, label: text, build: null, version: null };
}

function prNumber(message) {
  const first = message.split("\n")[0];
  const number = first.match(/^Merge pull request #(\d+)/)?.[1] ?? first.match(/\(#(\d+)\)\s*$/)?.[1];
  return number ? Number(number) : null;
}

async function readPullRequests(repo, numbers) {
  if (!numbers.length) return [];
  const [owner, name] = repo.split("/");
  const fields = "number title url body mergedAt baseRefName headRefName additions deletions changedFiles author { login } labels(first: 10) { nodes { name } }";
  const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${numbers
    .map((number) => `p${number}: pullRequest(number: ${number}) { ${fields} }`)
    .join(" ")} } }`;
  // The query goes in on stdin: a hundred aliases are past Windows' command-line limit.
  const answer = JSON.parse(await gh(["api", "graphql", "--input", "-"], { input: JSON.stringify({ query, variables: { owner, name } }) }));
  return Object.values(answer.data?.repository ?? {}).filter(Boolean);
}

// feature | fix | improvement | chore: from labels, a conventional-commit title ("fix(x): ...") or branch prefix
// ("fix/..."), else the title's first word.
function kind(pr) {
  const labels = (pr.labels?.nodes ?? []).map((label) => label.name.toLowerCase());
  const title = pr.title.toLowerCase();
  const branch = (pr.headRefName ?? "").toLowerCase();
  const prefix = title.match(/^(\w+)(\([^)]*\))?!?:/)?.[1] ?? branch.match(/^(\w+)[/-]/)?.[1];
  const labelled = (...words) => labels.some((name) => words.some((word) => name.includes(word)));
  if (labelled("bug", "fix") || ["fix", "bugfix", "hotfix", "bug"].includes(prefix)) return "fix";
  if (labelled("feature", "enhancement") || ["feat", "feature"].includes(prefix)) return "feature";
  if (labelled("chore", "dependencies", "documentation") || ["chore", "ci", "build", "docs", "test", "deps", "dependabot", "release"].includes(prefix)) return "chore";
  if (/^(dev|develop|stage|stg|release)$/.test(branch)) return "chore";
  if (labelled("improvement", "performance", "refactor") || ["refactor", "perf", "improvement", "style"].includes(prefix)) return "improvement";
  if (/^(fix|fixed|fixes|resolve|resolved|correct)\b/.test(title)) return "fix";
  if (/^(improve|update|refactor|optimi[sz]e|speed|clean|tweak)/.test(title)) return "improvement";
  if (/^(bump|merge|release)\b/.test(title)) return "chore";
  return "feature";
}

function isRelease(item) {
  return item.kind === "chore" && /^(dev|develop|stage|stg|release)/i.test(item.head ?? "");
}

// The first prose of a PR description: no templates' headings, checklists, images, links' URLs or HTML comments.
function summarize(body) {
  const text = body
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !/^(#|- \[[ x]\]|\|)/i.test(line) && !/^(!\[|<img)/i.test(line))
    .join(" ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s*\(?https?:\/\/\S+\)?/g, "")
    .replace(/[*_`>]/g, "")
    .replace(/^[-•]\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > SUMMARY ? `${text.slice(0, SUMMARY - 1).replace(/\s+\S*$/, "")}…` : text;
}
