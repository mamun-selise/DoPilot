import type { CustomRule, MatchCondition, Policy, ScopedExclusion } from "./policy";
import { SCORE, SIGNATURES, THRESHOLD, type RequestFacts, type Severity, type Signature, type Target, type Transform } from "./signatures";
import type { TestRequest } from "./request";

// Runs a request through a policy the way Azure WAF does: custom rules by priority first (an Allow or Block ends
// it there), then the managed rules, adding up an anomaly score per matched rule and field; 5 or more blocks.

export type FieldKind = "query" | "post" | "json" | "xml" | "header" | "cookie" | "uri" | "filename" | "body" | "request";
type Field = { key: string; kind: FieldKind; name: string; value: string };

export type RuleHit = {
  ruleId: string;
  group: string;
  message: string;
  severity: Severity;
  score: number;
  field: string; // CRS-style, e.g. ARGS:CasePayload.Name
  kind: FieldKind;
  name: string;
  value: string;
  matched: string;
  action: string; // AnomalyScoring, Block, Log, Allow
  state: "active" | "disabled" | "excluded";
  excludedBy?: ScopedExclusion;
};

export type CustomStatus = "match" | "noMatch" | "ambiguous" | "clientDependent" | "rateLimit" | "disabled" | "otherHost" | "notReached";
export type CustomOutcome = { rule: CustomRule; status: CustomStatus; matchedInsensitive?: boolean; matchedSensitive?: boolean };

export type Verdict = "block" | "pass" | "log" | "allow";
export type Note = { code: string; values?: Record<string, string | number> };

export type TestResult = {
  verdict: Verdict;
  score: number;
  threshold: number;
  confidence: "high" | "medium" | "low";
  decidedBy: "custom" | "managed" | "policy" | "none";
  decidingRule?: string;
  hits: RuleHit[];
  custom: CustomOutcome[];
  notes: Note[];
  host: string;
  path: string;
};

export type TestContext = { host: string; clientIp?: string; country?: string };

const MAX_BODY = 128 * 1024;

export function resolveUrl(request: TestRequest, host: string) {
  try {
    if (/^https?:\/\//i.test(request.url)) return new URL(request.url);
    return new URL(request.url.startsWith("/") ? request.url : `/${request.url}`, `https://${host || "localhost"}`);
  } catch {
    return new URL("https://invalid.local/");
  }
}

function header(request: TestRequest, name: string) {
  return request.headers.find(([each]) => each.toLowerCase() === name)?.[1];
}

function flattenJson(value: unknown, path: string, out: Field[]) {
  if (Array.isArray(value)) value.forEach((item) => flattenJson(item, path, out));
  else if (value && typeof value === "object")
    for (const [key, child] of Object.entries(value)) flattenJson(child, path ? `${path}.${key}` : key, out);
  else if (path) out.push({ key: `ARGS:${path}`, kind: "json", name: path, value: value === null ? "null" : String(value) });
}

function safeDecode(text: string) {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
}

/** Everything the rules look at, split the way ModSecurity collections are. */
function inspect(request: TestRequest, policy: Policy, url: URL, notes: Note[]) {
  const fields: Field[] = [];
  for (const [name, value] of url.searchParams) fields.push({ key: `ARGS:${name}`, kind: "query", name, value });
  const contentType = header(request, "content-type") ?? "";
  let bodyParseError = false;
  if (request.body && !policy.bodyCheck) notes.push({ code: "bodyCheckOff" });
  else if (request.body) {
    if (request.body.length > MAX_BODY) notes.push({ code: "bodyTruncated", values: { size: Math.round(request.body.length / 1024) } });
    const body = request.body.slice(0, MAX_BODY);
    const type = contentType.toLowerCase();
    if (/json/.test(type)) {
      try {
        flattenJson(JSON.parse(body), "", fields);
      } catch {
        bodyParseError = true;
      }
    } else if (type.includes("application/x-www-form-urlencoded")) {
      for (const [name, value] of new URLSearchParams(body)) fields.push({ key: `ARGS:${name}`, kind: "post", name, value });
    } else if (type.includes("multipart/form-data")) {
      const boundary = /boundary=("?)([^";]+)\1/i.exec(contentType)?.[2];
      if (!boundary) bodyParseError = true;
      for (const part of boundary ? body.split(`--${boundary}`) : []) {
        const name = /name="([^"]*)"/i.exec(part)?.[1];
        const start = part.search(/\r?\n\r?\n/);
        if (name !== undefined && start >= 0) fields.push({ key: `ARGS:${name}`, kind: "post", name, value: part.slice(start).replace(/^\r?\n\r?\n/, "").replace(/\r?\n$/, "") });
      }
    } else if (/xml/.test(type)) {
      fields.push({ key: "XML:/*", kind: "xml", name: "", value: body.replace(/<[^>]+>/g, " ") });
    } else notes.push({ code: "bodyNotParsed", values: { type: type || "none" } });
  }
  const cookies: Field[] = [];
  const headers: Field[] = [];
  for (const [name, value] of request.headers) {
    if (name.toLowerCase() === "cookie") {
      for (const part of value.split(";")) {
        const eq = part.indexOf("=");
        const cookieName = (eq < 0 ? part : part.slice(0, eq)).trim();
        if (cookieName) cookies.push({ key: `REQUEST_COOKIES:${cookieName}`, kind: "cookie", name: cookieName, value: eq < 0 ? "" : part.slice(eq + 1).trim() });
      }
    } else headers.push({ key: `REQUEST_HEADERS:${name}`, kind: "header", name, value });
  }
  const rawUri = request.url.replace(/^https?:\/\/[^/]+/i, "") || "/";
  const facts: RequestFacts = {
    method: request.method.toUpperCase(),
    host: header(request, "host") ?? url.hostname,
    path: url.pathname,
    headers: new Map(request.headers.map(([name, value]) => [name.toLowerCase(), value])),
    contentType,
    body: request.body,
    bodyParseError
  };
  const byTarget = (target: Target): Field[] => {
    const args = fields.filter((field) => field.kind !== "xml" || target === "ARGS");
    switch (target) {
      case "ARGS":
        return args;
      case "ARGS_NAMES":
        return fields.filter((field) => field.name).map((field) => ({ ...field, key: `ARGS_NAMES:${field.name}`, value: field.name }));
      case "COOKIES":
        return cookies;
      case "COOKIE_NAMES":
        return cookies.map((field) => ({ ...field, key: `REQUEST_COOKIES_NAMES:${field.name}`, value: field.name }));
      case "HEADERS":
        return headers;
      case "UA_REFERER":
        return headers.filter((field) => /^(user-agent|referer)$/i.test(field.name));
      case "URI":
        return [{ key: "REQUEST_URI_RAW", kind: "uri", name: "", value: rawUri }];
      case "FILENAME":
        return [{ key: "REQUEST_FILENAME", kind: "filename", name: "", value: safeDecode(url.pathname) }];
      case "BODY":
        return request.body ? [{ key: "REQUEST_BODY", kind: "body", name: "", value: request.body }] : [];
    }
  };
  return { facts, byTarget, args: fields, cookies };
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&", nbsp: " ", colon: ":", lpar: "(", rpar: ")", sol: "/", bsol: "\\", tab: "\t", newline: "\n" };

function transform(value: string, transforms: Transform[]) {
  let out = value;
  for (const each of transforms) {
    if (each === "urlDecode") out = safeDecode(out);
    else if (each === "htmlDecode")
      out = out.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));?/gi, (whole, hex: string | undefined, dec: string | undefined, name: string | undefined) =>
        hex ? String.fromCharCode(parseInt(hex, 16)) : dec ? String.fromCharCode(Number(dec)) : ENTITIES[name!.toLowerCase()] ?? whole
      );
    else if (each === "cmdLine") out = out.replace(/[\\"'^]/g, "").replace(/\s+/g, " ").toLowerCase();
    else if (each === "compress") out = out.replace(/\s+/g, " ");
    else if (each === "removeNulls") out = out.replace(/\x00/g, "");
    else if (each === "utf8Bytes") out = Array.from(new TextEncoder().encode(out), (byte) => String.fromCharCode(byte)).join("");
  }
  return out;
}

/** Turns a byte string back into readable text for display (a cut multi-byte character shows as �). */
const fromBytes = (text: string) => new TextDecoder().decode(Uint8Array.from(text, (char) => char.charCodeAt(0)));

// Which exclusion match variables cover which fields (Front Door names first, then Application Gateway's).
function exclusionKinds(variable: string): FieldKind[] {
  const name = variable.toLowerCase();
  if (name.startsWith("querystringarg")) return ["query"];
  if (name.startsWith("requestbodypostarg")) return ["post"];
  if (name.startsWith("requestbodyjsonarg")) return ["json"];
  if (name.startsWith("requestarg")) return ["query", "post", "json"];
  if (name.startsWith("requestheader")) return ["header"];
  if (name.startsWith("requestcookie")) return ["cookie"];
  return [];
}

function selectorMatches(operator: string, selector: string, name: string) {
  const a = name.toLowerCase();
  const b = selector.toLowerCase();
  switch (operator.toLowerCase()) {
    case "equalsany":
      return true;
    case "contains":
      return a.includes(b);
    case "startswith":
      return a.startsWith(b);
    case "endswith":
      return a.endsWith(b);
    default:
      return a === b;
  }
}

// OWASP CRS rule sets name groups in full (REQUEST-932-APPLICATION-ATTACK-RCE), DRS in short (RCE).
const CRS_GROUPS: Record<string, string> = {
  "METHOD-ENFORCEMENT": "REQUEST-911-METHOD-ENFORCEMENT",
  "PROTOCOL-ENFORCEMENT": "REQUEST-920-PROTOCOL-ENFORCEMENT",
  "PROTOCOL-ATTACK": "REQUEST-921-PROTOCOL-ATTACK",
  LFI: "REQUEST-930-APPLICATION-ATTACK-LFI",
  RFI: "REQUEST-931-APPLICATION-ATTACK-RFI",
  RCE: "REQUEST-932-APPLICATION-ATTACK-RCE",
  PHP: "REQUEST-933-APPLICATION-ATTACK-PHP",
  NODEJS: "REQUEST-934-APPLICATION-ATTACK-NODEJS",
  XSS: "REQUEST-941-APPLICATION-ATTACK-XSS",
  SQLI: "REQUEST-942-APPLICATION-ATTACK-SQLI",
  FIX: "REQUEST-943-APPLICATION-ATTACK-SESSION-FIXATION",
  JAVA: "REQUEST-944-APPLICATION-ATTACK-JAVA"
};
const shortGroup = (group: string) =>
  (Object.keys(CRS_GROUPS).find((key) => CRS_GROUPS[key]!.toLowerCase() === group.toLowerCase()) ?? group).toLowerCase();

function findExclusion(policy: Policy, signature: { id: string; group: string }, field: Field) {
  return policy.exclusions.find(
    (exclusion) =>
      (exclusion.level === "policy" ||
        exclusion.level === "ruleSet" ||
        (exclusion.level === "group" && shortGroup(exclusion.group ?? "") === shortGroup(signature.group)) ||
        (exclusion.level === "rule" && exclusion.ruleId === signature.id)) &&
      exclusionKinds(exclusion.matchVariable).includes(field.kind) &&
      selectorMatches(exclusion.operator, exclusion.selector, field.name)
  );
}

function snippet(value: string, index: number, length: number) {
  const start = Math.max(0, index - 30);
  const end = Math.min(value.length, index + length + 30);
  return `${start > 0 ? "…" : ""}${value.slice(start, end)}${end < value.length ? "…" : ""}`;
}

function managedHits(policy: Policy, view: ReturnType<typeof inspect>): RuleHit[] {
  const hits: RuleHit[] = [];
  const overrides = new Map(policy.overrides.map((rule) => [rule.ruleId, rule]));
  for (const signature of SIGNATURES) {
    const override = overrides.get(signature.id);
    const action = override?.action && override.action !== "AnomalyScoring" ? override.action : "AnomalyScoring";
    const base = { ruleId: signature.id, group: signature.group, message: signature.message, severity: signature.severity, score: SCORE[signature.severity], action };
    const state: RuleHit["state"] = override && !override.enabled ? "disabled" : "active";
    if (signature.check) {
      const found = signature.check(view.facts);
      if (found) hits.push({ ...base, field: found.field, kind: "request", name: "", value: found.value, matched: found.value, state });
      continue;
    }
    for (const target of signature.targets ?? []) {
      for (const field of view.byTarget(target)) {
        const match = test(signature, field.value, view.facts);
        if (!match) continue;
        if (hits.some((hit) => hit.ruleId === signature.id && hit.field === field.key)) continue;
        const excludedBy = state === "active" ? findExclusion(policy, signature, field) : undefined;
        hits.push({ ...base, field: field.key, kind: field.kind, name: field.name, value: snippet(match.subject, match.index, match.text.length), matched: match.text, state: excludedBy ? "excluded" : state, excludedBy });
      }
    }
  }
  return hits;
}

function test(signature: Signature, value: string, facts: RequestFacts) {
  if (signature.testValue) {
    const found = signature.testValue(value, facts);
    return found ? { subject: value, ...found } : null;
  }
  const subject = signature.transforms ? transform(value, signature.transforms) : value;
  const match = signature.pattern!.exec(subject);
  if (!match) return null;
  // Byte-level matches are shown as text again, from the start of the character the match begins inside.
  if (signature.transforms?.includes("utf8Bytes")) {
    let start = match.index;
    while (start > 0 && (subject.charCodeAt(start) & 0xc0) === 0x80) start--;
    const prefix = fromBytes(subject.slice(0, start));
    return { subject: fromBytes(subject), index: prefix.length, text: fromBytes(subject.slice(start, match.index + match[0].length)) };
  }
  return { subject, index: match.index, text: match[0] };
}

// ---- custom rules ----

function ipToNumber(ip: string) {
  const parts = ip.split(".").map(Number);
  return parts.length === 4 && parts.every((part) => part >= 0 && part <= 255) ? parts.reduce((total, part) => total * 256 + part, 0) : null;
}

function ipMatches(ip: string, range: string) {
  const [base, bits] = range.split("/");
  const address = ipToNumber(ip);
  const network = ipToNumber(base ?? "");
  if (address === null || network === null) return ip.toLowerCase() === range.toLowerCase();
  const block = 2 ** (32 - (bits === undefined ? 32 : Number(bits)));
  return Math.floor(address / block) === Math.floor(network / block);
}

function applyTransforms(value: string, transforms: string[]) {
  let out = value;
  for (const each of transforms) {
    const name = each.toLowerCase();
    if (name === "lowercase") out = out.toLowerCase();
    else if (name === "uppercase") out = out.toUpperCase();
    else if (name === "trim") out = out.trim();
    else if (name === "urldecode") out = safeDecode(out);
    else if (name === "urlencode") out = encodeURIComponent(out);
    else if (name === "removenulls") out = out.replace(/\x00/g, "");
  }
  return out;
}

type ConditionInput = { request: TestRequest; url: URL; host: string; context: TestContext; form: Map<string, string>; cookies: Map<string, string> };

/** The values a condition looks at; "unknown" when they depend on the client (address, country). */
function conditionValues(target: MatchCondition["targets"][number], operator: string, input: ConditionInput): string[] | "unknown" {
  const selector = target.selector?.toLowerCase();
  switch (target.variable) {
    case "RemoteAddr":
    case "SocketAddr":
      if (operator === "GeoMatch") return input.context.country ? [input.context.country.toUpperCase()] : "unknown";
      return input.context.clientIp ? [input.context.clientIp] : "unknown";
    case "RequestMethod":
      return [input.request.method.toUpperCase()];
    case "QueryString":
      if (!selector) return [input.url.search.replace(/^\?/, "")];
      return [...input.url.searchParams].filter(([name]) => name.toLowerCase() === selector).map(([, value]) => value);
    case "PostArgs":
      if (!selector) return [...input.form.values()];
      return [...input.form].filter(([name]) => name.toLowerCase() === selector).map(([, value]) => value);
    case "RequestUri":
      return [input.url.pathname + input.url.search];
    case "RequestHeader":
    case "RequestHeaders":
      if (selector === "host") return [input.host];
      return input.request.headers.filter(([name]) => name.toLowerCase() === selector).map(([, value]) => value);
    case "RequestBody":
      return input.request.body ? [input.request.body] : [];
    case "Cookies":
    case "RequestCookies":
      if (!selector) return [...input.cookies.values()];
      return [...input.cookies].filter(([name]) => name.toLowerCase() === selector).map(([, value]) => value);
    default:
      return "unknown";
  }
}

function operatorMatches(operator: string, value: string, wanted: string, caseSensitive: boolean) {
  const a = caseSensitive ? value : value.toLowerCase();
  const b = caseSensitive ? wanted : wanted.toLowerCase();
  const number = (text: string) => (/^-?\d+(\.\d+)?$/.test(text) ? Number(text) : text.length);
  switch (operator) {
    case "Any":
      return true;
    case "Equal":
      return a === b;
    case "Contains":
      return a.includes(b);
    case "BeginsWith":
      return a.startsWith(b);
    case "EndsWith":
      return a.endsWith(b);
    case "RegEx":
      try {
        return new RegExp(wanted, caseSensitive ? "" : "i").test(value);
      } catch {
        return false;
      }
    case "IPMatch":
      return ipMatches(value, wanted);
    case "GeoMatch":
      return value.toUpperCase() === wanted.toUpperCase();
    case "LessThan":
      return number(value) < Number(wanted);
    case "GreaterThan":
      return number(value) > Number(wanted);
    case "LessThanOrEqual":
      return number(value) <= Number(wanted);
    case "GreaterThanOrEqual":
      return number(value) >= Number(wanted);
    default:
      return false;
  }
}

function conditionMatches(condition: MatchCondition, input: ConditionInput, caseSensitive: boolean): boolean | "unknown" {
  let hit = condition.operator === "Any";
  let unknown = false;
  for (const target of condition.targets) {
    const values = conditionValues(target, condition.operator, input);
    if (values === "unknown") unknown = true;
    else if (values.some((value) => condition.values.some((wanted) => operatorMatches(condition.operator, applyTransforms(value, condition.transforms), wanted, caseSensitive))))
      hit = true;
  }
  if (!hit && unknown) return "unknown";
  return condition.negate ? !hit : hit;
}

const isHostCondition = (condition: MatchCondition) =>
  condition.variable.startsWith("RequestHeader") && condition.selector?.toLowerCase() === "host" && !condition.negate;

function evaluateCustom(rule: CustomRule, input: ConditionInput): CustomOutcome {
  if (!rule.enabled) return { rule, status: "disabled" };
  const run = (caseSensitive: boolean) => {
    let unknown = false;
    for (const condition of rule.conditions) {
      const result = conditionMatches(condition, input, caseSensitive);
      if (result === "unknown") unknown = true;
      else if (!result) return isHostCondition(condition) ? "otherHost" : false;
    }
    return unknown ? "unknown" : true;
  };
  const sensitive = run(true);
  const insensitive = run(false);
  if (sensitive === "otherHost" && insensitive === "otherHost") return { rule, status: "otherHost" };
  if (rule.type === "RateLimitRule") return { rule, status: "rateLimit", matchedSensitive: sensitive === true };
  if (sensitive === "unknown" || insensitive === "unknown") return { rule, status: "clientDependent" };
  if ((sensitive === true) !== (insensitive === true)) return { rule, status: "ambiguous", matchedSensitive: sensitive === true, matchedInsensitive: insensitive === true };
  return { rule, status: sensitive === true ? "match" : "noMatch" };
}

const TERMINAL = new Set(["block", "redirect", "jschallenge", "captcha", "allow"]);

export function runTest(request: TestRequest, policy: Policy, context: TestContext): TestResult {
  const notes: Note[] = [];
  const url = resolveUrl(request, context.host);
  const host = (header(request, "host") ?? url.hostname).toLowerCase();
  const view = inspect(request, policy, url, notes);
  const hits = managedHits(policy, view);

  const form = new Map(view.args.filter((field) => field.kind === "post").map((field) => [field.name, field.value]));
  const cookies = new Map(view.cookies.map((field) => [field.name, field.value]));
  const input: ConditionInput = { request, url, host, context, form, cookies };
  const custom: CustomOutcome[] = [];
  let decision: { action: string; rule: string } | null = null;
  let ambiguous = false;
  let clientDependent = false;
  for (const rule of policy.customRules) {
    if (decision) {
      custom.push({ rule, status: "notReached" });
      continue;
    }
    const outcome = evaluateCustom(rule, input);
    custom.push(outcome);
    const action = rule.action.toLowerCase();
    // Ambiguous rules count as their case-sensitive result; both they and client-dependent ones lower confidence.
    if (outcome.status === "ambiguous" && TERMINAL.has(action)) ambiguous = true;
    if (outcome.status === "clientDependent" && TERMINAL.has(action)) clientDependent = true;
    const matched = outcome.status === "match" || (outcome.status === "ambiguous" && outcome.matchedSensitive);
    if (matched && TERMINAL.has(action)) decision = { action, rule: rule.name };
    if (outcome.status === "rateLimit") notes.push({ code: "rateLimit", values: { rule: rule.name } });
  }
  if (policy.ruleSets.some((set) => /bot/i.test(set.type))) notes.push({ code: "botManager" });
  const drs = policy.ruleSets.find((set) => /DefaultRuleSet|OWASP|DRS/i.test(set.type));
  if (!drs) notes.push({ code: "noManagedSet" });
  else if (!/^2\./.test(drs.version)) notes.push({ code: "otherVersion", values: { type: drs.type, version: drs.version } });
  notes.push({ code: "approximate" });

  const active = drs ? hits.filter((hit) => hit.state === "active") : [];
  const score = active.filter((hit) => hit.action === "AnomalyScoring").reduce((total, hit) => total + hit.score, 0);
  const immediate = active.find((hit) => hit.action.toLowerCase() === "block");
  const detection = policy.mode === "Detection";
  const block = (verdict: Verdict): Verdict => (detection && verdict === "block" ? "log" : verdict);

  let verdict: Verdict = "pass";
  let decidedBy: TestResult["decidedBy"] = "none";
  let decidingRule: string | undefined;
  if (!policy.enabled) {
    decidedBy = "policy";
    notes.unshift({ code: "policyDisabled" });
  } else if (decision) {
    verdict = block(decision.action === "allow" ? "allow" : "block");
    decidedBy = "custom";
    decidingRule = decision.rule;
  } else if (immediate || score >= THRESHOLD) {
    verdict = block("block");
    decidedBy = "managed";
    decidingRule = immediate?.ruleId;
  }
  if (detection) notes.unshift({ code: "detectionMode" });
  if (view.facts.bodyParseError) notes.push({ code: "bodyParseError" });

  const confidence = ambiguous || view.facts.bodyParseError ? "low" : clientDependent || active.length || !drs || !/^2\./.test(drs.version) ? "medium" : "high";
  return { verdict, score, threshold: THRESHOLD, confidence, decidedBy, decidingRule, hits, custom, notes, host, path: url.pathname };
}

// ---- exclusions to copy ----

export function exclusionVariable(kind: FieldKind, policy: Policy): string | null {
  const frontDoor: Partial<Record<FieldKind, string>> = {
    query: "QueryStringArgNames",
    post: "RequestBodyPostArgNames",
    json: "RequestBodyJsonArgNames",
    header: "RequestHeaderNames",
    cookie: "RequestCookieNames"
  };
  const appGateway: Partial<Record<FieldKind, string>> = { query: "RequestArgNames", post: "RequestArgNames", json: "RequestArgNames", header: "RequestHeaderNames", cookie: "RequestCookieNames" };
  return (policy.kind === "ApplicationGateway" ? appGateway : frontDoor)[kind] ?? null;
}

/** Policy JSON that excludes the given fields from their rules, in the shape of the policy's own WAF. */
export function exclusionJson(hits: RuleHit[], policy: Policy): string {
  const drs = policy.ruleSets.find((set) => /DefaultRuleSet|OWASP|DRS/i.test(set.type)) ?? { type: "Microsoft_DefaultRuleSet", version: "2.1" };
  const usable = hits.filter((hit) => exclusionVariable(hit.kind, policy));
  if (policy.kind === "ApplicationGateway") {
    const byField = new Map<string, RuleHit[]>();
    for (const hit of usable) {
      const key = `${exclusionVariable(hit.kind, policy)}|${hit.name}`;
      byField.set(key, [...(byField.get(key) ?? []), hit]);
    }
    const exclusions = [...byField.values()].map((group) => ({
      matchVariable: exclusionVariable(group[0]!.kind, policy),
      selectorMatchOperator: "Equals",
      selector: group[0]!.name,
      exclusionManagedRuleSets: [
        {
          ruleSetType: drs.type,
          ruleSetVersion: drs.version,
          ruleGroups: groupBy(group, (hit) => ruleGroupName(hit.group, drs.type)).map(([ruleGroupName, items]) => ({ ruleGroupName, rules: unique(items.map((hit) => hit.ruleId)).map((ruleId) => ({ ruleId })) }))
        }
      ]
    }));
    return JSON.stringify(exclusions.length === 1 ? exclusions[0] : exclusions, null, 2);
  }
  const overrides = groupBy(usable, (hit) => ruleGroupName(hit.group, drs.type)).map(([ruleGroupName, items]) => ({
    ruleGroupName,
    rules: groupBy(items, (hit) => hit.ruleId).map(([ruleId, ruleHits]) => {
      const existing = policy.overrides.find((rule) => rule.ruleId === ruleId);
      return {
        ruleId,
        enabledState: "Enabled",
        action: existing?.action ?? "AnomalyScoring",
        exclusions: unique(ruleHits.map((hit) => hit.name)).map((selector) => ({
          matchVariable: exclusionVariable(ruleHits.find((hit) => hit.name === selector)!.kind, policy),
          selectorMatchOperator: "Equals",
          selector
        }))
      };
    })
  }));
  return JSON.stringify(overrides.length === 1 ? overrides[0] : { ruleGroupOverrides: overrides }, null, 2);
}

const ruleGroupName = (group: string, ruleSetType: string) => (/owasp/i.test(ruleSetType) ? CRS_GROUPS[group] ?? group : group);

function groupBy<T>(items: T[], key: (item: T) => string): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) map.set(key(item), [...(map.get(key(item)) ?? []), item]);
  return [...map];
}

const unique = <T,>(items: T[]) => [...new Set(items)];

/** The score once these hits are gone, for "what if this field were excluded". */
export function scoreWithout(result: TestResult, removed: RuleHit[]) {
  return result.hits
    .filter((hit) => hit.state === "active" && hit.action === "AnomalyScoring" && !removed.includes(hit))
    .reduce((total, hit) => total + hit.score, 0);
}
