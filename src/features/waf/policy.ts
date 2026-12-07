// An Azure WAF policy (Front Door `Microsoft.Network/frontdoorWebApplicationFirewallPolicies` or Application Gateway
// `ApplicationGatewayWebApplicationFirewallPolicies`, as ARM or `az ... show` JSON) reduced to what the tester needs.

export type Exclusion = { matchVariable: string; operator: string; selector: string };
export type ExclusionScope = { level: "policy" | "ruleSet" | "group" | "rule"; group?: string; ruleId?: string };
export type ScopedExclusion = Exclusion & ExclusionScope;

export type RuleOverride = { ruleId: string; group: string; enabled: boolean; action?: string };

export type MatchCondition = {
  variable: string; // RequestHeader, QueryString, RemoteAddr, …
  selector?: string;
  operator: string;
  negate: boolean;
  values: string[];
  transforms: string[];
};

export type CustomRule = {
  name: string;
  priority: number;
  enabled: boolean;
  type: "MatchRule" | "RateLimitRule";
  action: string;
  conditions: MatchCondition[];
};

export type Policy = {
  kind: "FrontDoor" | "ApplicationGateway";
  name: string;
  enabled: boolean;
  mode: "Prevention" | "Detection";
  bodyCheck: boolean;
  ruleSets: { type: string; version: string }[];
  overrides: RuleOverride[];
  exclusions: ScopedExclusion[];
  customRules: CustomRule[];
  hosts: string[];
};

/** A policy as kept in the browser: the JSON as imported plus who/what/when it came from. */
export type StoredPolicy = {
  id: string;
  label: string; // environment, e.g. prod
  commit: string;
  sha: string;
  importedAt: string;
  raw: unknown;
};

type Json = Record<string, unknown>;
const obj = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown) => (typeof value === "string" ? value : value == null ? "" : String(value));
const pick = (source: Json, ...keys: string[]) => {
  for (const key of keys) {
    const found = Object.keys(source).find((each) => each.toLowerCase() === key.toLowerCase());
    if (found !== undefined && source[found] !== undefined) return source[found];
  }
  return undefined;
};

function readExclusion(raw: unknown): Exclusion {
  const source = obj(raw);
  return {
    matchVariable: str(pick(source, "matchVariable")),
    operator: str(pick(source, "selectorMatchOperator")) || "Equals",
    selector: str(pick(source, "selector"))
  };
}

/** Reads policy JSON in either Azure shape; throws when it is neither. */
export function readPolicy(raw: unknown): Policy {
  const root = obj(Array.isArray(raw) ? raw[0] : raw);
  const props = Object.keys(obj(root.properties)).length ? obj(root.properties) : root;
  const managed = obj(pick(props, "managedRules"));
  const sets = arr(pick(managed, "managedRuleSets"));
  const customRaw = pick(props, "customRules");
  if (!sets.length && customRaw === undefined) throw new Error("No managedRules or customRules found; export the WAF policy as JSON (az network front-door waf-policy show).");
  const appGateway = Array.isArray(customRaw) || pick(managed, "exclusions") !== undefined || str(root.type).toLowerCase().includes("applicationgateway");
  const settings = obj(pick(props, "policySettings"));

  const overrides: RuleOverride[] = [];
  const exclusions: ScopedExclusion[] = [];
  for (const exclusion of arr(pick(managed, "exclusions"))) {
    // Application Gateway: exclusions sit beside the rule sets and name their own scope.
    const base = readExclusion(exclusion);
    const scoped = arr(pick(obj(exclusion), "exclusionManagedRuleSets"));
    if (!scoped.length) exclusions.push({ ...base, level: "policy" });
    for (const set of scoped) {
      const groups = arr(pick(obj(set), "ruleGroups"));
      if (!groups.length) exclusions.push({ ...base, level: "ruleSet" });
      for (const group of groups) {
        const groupName = str(pick(obj(group), "ruleGroupName"));
        const rules = arr(pick(obj(group), "rules"));
        if (!rules.length) exclusions.push({ ...base, level: "group", group: groupName });
        for (const rule of rules) exclusions.push({ ...base, level: "rule", group: groupName, ruleId: str(pick(obj(rule), "ruleId")) });
      }
    }
  }
  const ruleSets = sets.map((rawSet) => {
    const set = obj(rawSet);
    for (const exclusion of arr(pick(set, "exclusions"))) exclusions.push({ ...readExclusion(exclusion), level: "ruleSet" });
    for (const rawGroup of arr(pick(set, "ruleGroupOverrides"))) {
      const group = obj(rawGroup);
      const groupName = str(pick(group, "ruleGroupName"));
      for (const exclusion of arr(pick(group, "exclusions"))) exclusions.push({ ...readExclusion(exclusion), level: "group", group: groupName });
      for (const rawRule of arr(pick(group, "rules"))) {
        const rule = obj(rawRule);
        const ruleId = str(pick(rule, "ruleId"));
        const state = str(pick(rule, "enabledState", "state"));
        overrides.push({ ruleId, group: groupName, enabled: state.toLowerCase() !== "disabled", action: str(pick(rule, "action")) || undefined });
        for (const exclusion of arr(pick(rule, "exclusions"))) exclusions.push({ ...readExclusion(exclusion), level: "rule", group: groupName, ruleId });
      }
    }
    return { type: str(pick(set, "ruleSetType")), version: str(pick(set, "ruleSetVersion")) };
  });

  const customRules = (Array.isArray(customRaw) ? customRaw : arr(pick(obj(customRaw), "rules"))).map((rawRule): CustomRule => {
    const rule = obj(rawRule);
    return {
      name: str(pick(rule, "name")),
      priority: Number(pick(rule, "priority") ?? 0),
      enabled: str(pick(rule, "enabledState", "state")).toLowerCase() !== "disabled",
      type: str(pick(rule, "ruleType")) === "RateLimitRule" ? "RateLimitRule" : "MatchRule",
      action: str(pick(rule, "action")) || "Block",
      conditions: arr(pick(rule, "matchConditions")).map((rawCondition) => {
        const condition = obj(rawCondition);
        // Application Gateway names the variables in a list; Front Door has one variable and selector.
        const variable = obj(arr(pick(condition, "matchVariables"))[0]);
        return {
          variable: str(pick(condition, "matchVariable") ?? pick(variable, "variableName")),
          selector: str(pick(condition, "selector") ?? pick(variable, "selector")) || undefined,
          operator: str(pick(condition, "operator")),
          negate: Boolean(pick(condition, "negateCondition", "negationConditon", "negationCondition")),
          values: arr(pick(condition, "matchValue", "matchValues")).map(str),
          transforms: arr(pick(condition, "transforms")).map(str)
        };
      })
    };
  });
  customRules.sort((a, b) => a.priority - b.priority);

  const hosts = new Set<string>();
  for (const rule of customRules)
    for (const condition of rule.conditions)
      if (condition.variable === "RequestHeader" && condition.selector?.toLowerCase() === "host" && !condition.negate && /^(Equal|EndsWith|Contains|BeginsWith)$/.test(condition.operator))
        for (const value of condition.values) if (/^[\w.-]+\.[a-z]{2,}$/i.test(value)) hosts.add(value.toLowerCase());

  return {
    kind: appGateway ? "ApplicationGateway" : "FrontDoor",
    name: str(root.name) || "policy",
    enabled: str(pick(settings, "enabledState", "state") ?? "Enabled").toLowerCase() !== "disabled",
    mode: str(pick(settings, "mode")).toLowerCase() === "detection" ? "Detection" : "Prevention",
    bodyCheck: str(pick(settings, "requestBodyCheck") ?? "Enabled").toLowerCase() !== "disabled" && pick(settings, "requestBodyCheck") !== false,
    ruleSets,
    overrides,
    exclusions,
    customRules,
    hosts: [...hosts].sort()
  };
}

/** The first 8 hex characters of the SHA-256 of the policy text, to tell two imports apart. */
export async function shortSha(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("").slice(0, 8);
}

// A change between two policies, as a line in the comparison.
export type PolicyChange = { area: string; change: "added" | "removed" | "changed"; text: string };

export function comparePolicies(before: Policy, after: Policy): PolicyChange[] {
  const changes: PolicyChange[] = [];
  const diff = <T,>(area: string, a: T[], b: T[], key: (item: T) => string, text: (item: T) => string, same?: (x: T, y: T) => boolean) => {
    const left = new Map(a.map((item) => [key(item), item]));
    const right = new Map(b.map((item) => [key(item), item]));
    for (const [id, item] of right) {
      const old = left.get(id);
      if (!old) changes.push({ area, change: "added", text: text(item) });
      else if (same && !same(old, item)) changes.push({ area, change: "changed", text: `${text(old)} → ${text(item)}` });
    }
    for (const [id, item] of left) if (!right.has(id)) changes.push({ area, change: "removed", text: text(item) });
  };
  if (before.mode !== after.mode) changes.push({ area: "settings", change: "changed", text: `mode ${before.mode} → ${after.mode}` });
  if (before.enabled !== after.enabled) changes.push({ area: "settings", change: "changed", text: `policy ${before.enabled ? "enabled" : "disabled"} → ${after.enabled ? "enabled" : "disabled"}` });
  if (before.bodyCheck !== after.bodyCheck) changes.push({ area: "settings", change: "changed", text: `request body check ${before.bodyCheck ? "on" : "off"} → ${after.bodyCheck ? "on" : "off"}` });
  diff("ruleSets", before.ruleSets, after.ruleSets, (set) => `${set.type} ${set.version}`, (set) => `${set.type} ${set.version}`);
  diff(
    "rules",
    before.overrides,
    after.overrides,
    (rule) => rule.ruleId,
    (rule) => `${rule.ruleId} (${rule.group}) ${rule.enabled ? "enabled" : "disabled"}${rule.action ? ` · ${rule.action}` : ""}`,
    (x, y) => x.enabled === y.enabled && x.action === y.action
  );
  const exclusionKey = (item: ScopedExclusion) => `${item.level}|${item.group ?? ""}|${item.ruleId ?? ""}|${item.matchVariable}|${item.operator}|${item.selector}`.toLowerCase();
  diff("exclusions", before.exclusions, after.exclusions, exclusionKey, describeExclusion);
  diff(
    "customRules",
    before.customRules,
    after.customRules,
    (rule) => rule.name,
    (rule) => `${rule.name} (priority ${rule.priority}, ${rule.action}${rule.enabled ? "" : ", disabled"})`,
    (x, y) => JSON.stringify(x) === JSON.stringify(y)
  );
  return changes;
}

export function describeExclusion(item: ScopedExclusion) {
  const scope = item.level === "rule" ? `rule ${item.ruleId}` : item.level === "group" ? `group ${item.group}` : item.level === "ruleSet" ? "rule set" : "policy";
  return `${item.matchVariable} ${item.operator} "${item.selector}" on ${scope}`;
}
