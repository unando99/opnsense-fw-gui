/**
 * Rule model and filtering for the rules grid.
 *
 * OPNsense's `firewall/filter/searchRule` returns rows with raw values (e.g. `interface: "lan,opt1"`)
 * plus `%field` display values where they differ (e.g. `"%interface": "LAN,DMZ"`).
 */

export type Action = "pass" | "block" | "reject" | "match";

export interface Endpoint {
  /** Raw values, e.g. `["lan", "my_alias"]`. */
  values: string[];
  /** Display labels, same order as `values`. */
  labels: string[];
  /** Which values are aliases. */
  aliases: string[];
  not: boolean;
  port: string;
}

export interface Rule {
  /** Stable key for React. Automatic rules may have no uuid. */
  key: string;
  uuid: string | null;
  /** Position in the evaluated order (1-based), as returned by the firewall. */
  position: number;
  enabled: boolean;
  /** Automatic or legacy rules that this app can't edit. */
  readOnly: boolean;
  action: Action | string;
  quick: boolean;
  interfaces: string[];
  interfaceLabels: string[];
  interfaceNot: boolean;
  direction: string;
  ipVersion: string;
  protocol: string;
  source: Endpoint;
  destination: Endpoint;
  log: boolean;
  /** Policy routing gateway, empty for the routing table's default. */
  gateway: string;
  /** Schedule name, empty when the rule is always active. */
  schedule: string;
  categories: string[];
  categoryColors: string[];
  description: string;
  raw: Record<string, unknown>;
  /** Unapplied local changes to this rule. */
  pending?: PendingMark[];
}

export type PendingMark = "new" | "edited" | "deleted" | "moved" | "toggled";

export interface InterfaceOption {
  value: string;
  label: string;
  type: "floating" | "group" | "interface" | "any";
}

export interface InterfaceGroup {
  name: string;
  members: string[];
}

export interface Ruleset {
  rules: Rule[];
  interfaces: InterfaceOption[];
  groups: InterfaceGroup[];
  categories: string[];
  aliases: string[];
  /** Raw alias definitions, for resolving alias contents in the matrix. */
  aliasItems?: Record<string, unknown>[];
  /** Raw interface address rows, for each zone's subnets. */
  interfaceInfo?: Record<string, unknown>[];
}

const str = (v: unknown): string => (v === undefined || v === null ? "" : String(v));
const bool = (v: unknown): boolean => v === true || v === 1 || v === "1";
const list = (v: unknown): string[] =>
  str(v)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

interface AliasMeta {
  value?: string;
  "%value"?: string;
  isAlias?: boolean;
}

function endpoint(row: Record<string, unknown>, side: "source" | "destination"): Endpoint {
  const values = list(row[`${side}_net`]);
  const meta = Array.isArray(row[`alias_meta_${side}_net`]) ? (row[`alias_meta_${side}_net`] as AliasMeta[]) : [];
  const portMeta = Array.isArray(row[`alias_meta_${side}_port`])
    ? (row[`alias_meta_${side}_port`] as AliasMeta[])
    : [];
  const labels = values.map((v, i) => str(meta[i]?.["%value"]) || v);
  const aliases = [...meta, ...portMeta].filter((m) => m.isAlias && m.value).map((m) => m.value as string);
  return {
    values: values.length ? values : ["any"],
    labels: labels.length ? labels : ["any"],
    aliases,
    not: bool(row[`${side}_not`]),
    port: str(row[`${side}_port`]),
  };
}

interface CategoryMeta {
  name?: string;
  color?: string;
}

/** `categories` holds uuids; `category_colors` carries their names and colors. */
function categoriesOf(row: Record<string, unknown>): { categories: string[]; categoryColors: string[] } {
  const meta = Array.isArray(row.category_colors) ? (row.category_colors as CategoryMeta[]) : [];
  if (meta.length) {
    return { categories: meta.map((m) => str(m.name)), categoryColors: meta.map((m) => str(m.color)) };
  }
  const names = list(row["%categories"] ?? row.categories);
  return { categories: names, categoryColors: names.map(() => "") };
}

export function normalizeRule(row: Record<string, unknown>, index: number): Rule {
  const uuid = typeof row.uuid === "string" && row.uuid ? row.uuid : null;
  const interfaces = list(row.interface);
  const displayIfs = list(row["%interface"]);
  return {
    key: uuid ?? `auto-${index}`,
    uuid,
    position: index + 1,
    enabled: row.enabled === undefined ? true : bool(row.enabled),
    readOnly: !uuid || bool(row.legacy) || !/^[0-9a-f-]{36}$/i.test(uuid),
    action: str(row.action).toLowerCase() || "pass",
    quick: row.quick === undefined ? true : bool(row.quick),
    interfaces,
    interfaceLabels: interfaces.map((v, i) => friendlyInterfaceLabel(v, displayIfs[i] || v.toUpperCase())),
    interfaceNot: bool(row.interfacenot),
    direction: str(row.direction) || "in",
    ipVersion: str(row.ipprotocol) || "inet",
    protocol: str(row.protocol) || "any",
    source: endpoint(row, "source"),
    destination: endpoint(row, "destination"),
    log: bool(row.log),
    gateway: str(row.gateway),
    schedule: str(row.sched),
    ...categoriesOf(row),
    description: str(row.description ?? row.descr),
    raw: row,
  };
}

interface RawInterfaceSection {
  items?: { value: string; label: string; type: InterfaceOption["type"] }[];
}

/**
 * OPNsense shows built-in interfaces without a description as their uppercased
 * device name (e.g. "ENC0"). The value can be the device ("enc0") or an assigned
 * slot ("opt5"), so match on the label as well as the value.
 */
const BUILTIN_LABELS: Record<string, string> = { enc0: "IPsec", openvpn: "OpenVPN", wireguard: "WireGuard", lo0: "Loopback" };
export function friendlyInterfaceLabel(value: string, label: string): string {
  const fromLabel = BUILTIN_LABELS[label.trim().toLowerCase()];
  if (fromLabel) return fromLabel;
  return BUILTIN_LABELS[value] && (!label || label.toUpperCase() === value.toUpperCase()) ? BUILTIN_LABELS[value] : label;
}

export function normalizeRuleset(raw: {
  rules: Record<string, unknown>[];
  interfaces: Record<string, RawInterfaceSection>;
  groups: Record<string, unknown>[];
  categories: Record<string, unknown>[];
  aliasItems?: Record<string, unknown>[];
  interfaceInfo?: Record<string, unknown>[];
}): Ruleset {
  const rules = raw.rules.map(normalizeRule);
  const interfaces = ["floating", "groups", "interfaces", "any"]
    .flatMap((k) => raw.interfaces?.[k]?.items ?? [])
    .map((i) => ({ ...i, label: friendlyInterfaceLabel(i.value, i.label) }));
  const groups = raw.groups.map((g) => ({ name: str(g.ifname), members: list(g.members) })).filter((g) => g.name);
  const categories = Array.from(
    new Set([...raw.categories.map((c) => str(c.name)).filter(Boolean), ...rules.flatMap((r) => r.categories)]),
  ).sort((a, b) => a.localeCompare(b));
  const aliases = Array.from(new Set(rules.flatMap((r) => [...r.source.aliases, ...r.destination.aliases]))).sort(
    (a, b) => a.localeCompare(b),
  );
  return { rules, interfaces, groups, categories, aliases, aliasItems: raw.aliasItems, interfaceInfo: raw.interfaceInfo };
}

export interface RuleFilter {
  /** `__any` for all rules, `__floating` for floating rules, or an interface/group name. */
  scope: string;
  actions: string[];
  ipVersion: string;
  protocol: string;
  category: string;
  alias: string;
  search: string;
  showAutomatic: boolean;
  showDisabled: boolean;
  /** Limit to specific rules, e.g. the ones behind a zone matrix cell. */
  onlyKeys?: { keys: string[]; label: string };
}

export const defaultFilter: RuleFilter = {
  scope: "__any",
  actions: [],
  ipVersion: "",
  protocol: "",
  category: "",
  alias: "",
  search: "",
  showAutomatic: true,
  showDisabled: true,
};

/**
 * Mirrors how OPNsense decides which rules apply to an interface view:
 * floating rules (none, several, or inverted interfaces) show everywhere they could match,
 * and selecting an interface also shows rules on groups that contain it.
 */
export function matchesScope(rule: Rule, scope: string, groups: InterfaceGroup[]): boolean {
  if (scope === "__any") return true;
  const ifs = rule.interfaces;
  if (scope === "__floating") return ifs.length !== 1 || rule.interfaceNot;
  if (ifs.length === 0) return true;
  const selected = [scope, ...groups.filter((g) => g.members.includes(scope)).map((g) => g.name)];
  const overlap = ifs.some((i) => selected.includes(i));
  return rule.interfaceNot ? !overlap : overlap;
}

function searchText(rule: Rule): string {
  return [
    rule.description,
    rule.action,
    rule.protocol,
    ...rule.interfaces,
    ...rule.interfaceLabels,
    ...rule.source.values,
    ...rule.source.labels,
    rule.source.port,
    ...rule.destination.values,
    ...rule.destination.labels,
    rule.destination.port,
    ...rule.categories,
  ]
    .join(" ")
    .toLowerCase();
}

export function filterRules(rs: Ruleset, f: RuleFilter): Rule[] {
  const tokens = f.search.toLowerCase().split(/\s+/).filter(Boolean);
  const only = f.onlyKeys ? new Set(f.onlyKeys.keys) : null;
  return rs.rules.filter((r) => {
    if (only && !only.has(r.key)) return false;
    if (!f.showAutomatic && r.readOnly) return false;
    if (!f.showDisabled && !r.enabled) return false;
    if (!matchesScope(r, f.scope, rs.groups)) return false;
    if (f.actions.length && !f.actions.includes(r.action)) return false;
    if (f.ipVersion && r.ipVersion !== f.ipVersion && r.ipVersion !== "inet46") return false;
    if (f.protocol && r.protocol.toLowerCase() !== f.protocol.toLowerCase()) return false;
    if (f.category && !r.categories.includes(f.category)) return false;
    if (f.alias && ![...r.source.aliases, ...r.destination.aliases].includes(f.alias)) return false;
    if (tokens.length) {
      const text = searchText(r);
      if (!tokens.every((t) => text.includes(t))) return false;
    }
    return true;
  });
}

export const IP_VERSION_LABELS: Record<string, string> = { inet: "IPv4", inet6: "IPv6", inet46: "IPv4+6" };
export const DIRECTION_LABELS: Record<string, string> = { in: "In", out: "Out", any: "Both" };
