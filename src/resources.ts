/**
 * Field and column definitions for the aliases, zones and NAT screens, and the
 * conversion between OPNsense's get/set formats and simple form values.
 */
import { friendlyInterfaceLabel } from "./rules";

export type ResourceKind = "alias" | "group" | "portForward" | "outbound" | "oneToOne";

export type FieldKind =
  | "text"
  | "number"
  | "bool"
  /** Stored as `disabled`, shown as "Enabled". */
  | "boolInverted"
  | "select"
  | "multiselect"
  /** One entry per line (alias content). */
  | "lines"
  /** Address with alias and network suggestions. */
  | "address";

export interface FieldSpec {
  key: string;
  label: string;
  kind: FieldKind;
  hint?: string | ((v: FormValues) => string);
  placeholder?: string;
  showIf?: (v: FormValues) => boolean;
  /** Fields shown side by side share a row id. */
  row?: string;
  /** Shown under "More options". */
  advanced?: boolean;
}

export interface ColumnSpec {
  label: string;
  /** `ifs` maps interface ids (lan, opt1) to their names. */
  value: (row: Row, ifs: Record<string, string>) => string;
  className?: string;
}

export interface ResourceConfig {
  kind: ResourceKind;
  title: string;
  noun: string;
  blurb: string;
  /** Row key holding enabled/disabled, if the list can be switched on and off. */
  toggle: { key: string; inverted: boolean } | null;
  movable: boolean;
  nameKey: string;
  columns: ColumnSpec[];
  fields: FieldSpec[];
  isBuiltin?: (row: Row) => boolean;
  /** Field values for a new item, on top of the firewall's defaults. */
  defaults?: FormValues;
}

export type Row = Record<string, unknown>;
export type FormValues = Record<string, string>;
export interface Option {
  value: string;
  label: string;
}

/* ---------- reading rows ---------- */

function dig(obj: unknown, path: string): unknown {
  if (obj && typeof obj === "object" && path in (obj as Row)) return (obj as Row)[path];
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Row)[k] : undefined), obj);
}

function text(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(", ");
  if (typeof v === "object") {
    const opts = optionEntries(v);
    if (opts) return opts.filter((o) => o.selected).map((o) => o.label).join(", ");
    return "";
  }
  return String(v);
}

/** Stored value of a row field as text (option ids rather than their labels). */
export function rawValue(row: Row, key: string): string {
  return text(dig(row, key));
}

/** Display value of a row field: OPNsense adds `%field` with labels for option fields. */
export function cell(row: Row, key: string): string {
  const shown = text(dig(row, `%${key}`));
  return shown || text(dig(row, key));
}

const ifLabels = (s: string, ifs: Record<string, string>) =>
  s
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => ifs[p] ?? friendlyInterfaceLabel(p.toLowerCase(), p))
    .join(", ");

const not = (row: Row, key: string) => (["1", "true"].includes(cell(row, key).toLowerCase()) ? "not " : "");
const withPort = (addr: string, port: string) => (port ? `${addr || "any"}:${port}` : addr || "any");

export function rowEnabled(cfg: ResourceConfig, row: Row): boolean {
  if (!cfg.toggle) return true;
  const raw = String(dig(row, cfg.toggle.key) ?? "").trim();
  const on = raw === "1" || raw.toLowerCase() === "true";
  return cfg.toggle.inverted ? !on : raw === "" ? true : on;
}

/* ---------- option fields ---------- */

/** `{key: {value: label, selected: 0|1}}` maps used by OPNsense for choice fields. */
function optionEntries(v: unknown): (Option & { selected: boolean })[] | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const entries = Object.entries(v as Row);
  if (!entries.every(([, e]) => e && typeof e === "object" && "selected" in (e as Row))) return null;
  return entries.map(([value, e]) => ({
    value,
    label: friendlyInterfaceLabel(value, String((e as Row).value ?? value)),
    selected: Number((e as Row).selected) === 1 || (e as Row).selected === true,
  }));
}

export interface Loaded {
  values: FormValues;
  options: Record<string, Option[]>;
}

/** Converts a getItem/getRule response to form values and per-field choices. */
export function fromApi(fields: FieldSpec[], raw: Row): Loaded {
  const values: FormValues = {};
  const options: Record<string, Option[]> = {};
  for (const f of fields) {
    const v = dig(raw, f.key);
    const opts = optionEntries(v);
    if (opts) {
      options[f.key] = opts.filter((o) => o.value !== "" || f.kind === "select").map(({ value, label }) => ({ value, label }));
      const sel = opts.filter((o) => o.selected).map((o) => o.value);
      values[f.key] = f.kind === "lines" ? sel.join("\n") : sel.join(",");
    } else if (Array.isArray(v)) {
      values[f.key] = v.map(String).join(f.kind === "lines" ? "\n" : ",");
    } else if (f.kind === "lines") {
      values[f.key] = String(v ?? "").replace(/,/g, "\n");
    } else {
      values[f.key] = v === undefined || v === null ? "" : String(v);
    }
    if (f.kind === "boolInverted") values[f.key] = values[f.key] === "1" ? "0" : "1";
  }
  return { values, options };
}

/** Builds the nested body OPNsense expects from flat form values. */
export function toApi(fields: FieldSpec[], values: FormValues): Row {
  const out: Row = {};
  for (const f of fields) {
    let v = values[f.key] ?? "";
    if (f.showIf && !f.showIf(values) && f.kind !== "bool") continue;
    if (f.kind === "boolInverted") v = v === "1" ? "0" : "1";
    if (f.kind === "lines") v = v.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).join("\n");
    if (f.kind === "address") v = v.trim();
    const parts = f.key.split(".");
    let node = out;
    for (const p of parts.slice(0, -1)) node = (node[p] ??= {}) as Row;
    node[parts[parts.length - 1]] = v;
  }
  return out;
}

/* ---------- definitions ---------- */

const URL_TYPES = ["url", "urltable", "urljson"];
const CONTENT_HINTS: Record<string, string> = {
  host: "One IP address, range or hostname per line, e.g. 192.168.1.10 or nas.lan.",
  network: "One network per line, e.g. 10.0.20.0/24.",
  port: "One port or range per line, e.g. 443 or 8000:8080.",
  url: "One URL per line pointing to a list of addresses.",
  urltable: "One URL per line pointing to a list of addresses, refreshed on a schedule.",
  urljson: "One URL per line returning JSON.",
  geoip: "One country code per line, e.g. US or NL. Needs a GeoIP source under Firewall › Aliases › GeoIP settings.",
  networkgroup: "One alias name per line to combine.",
  mac: "One MAC address (or partial prefix) per line.",
  asn: "One AS number per line, e.g. 13335.",
  dynipv6host: "One IPv6 host suffix per line, e.g. ::1:2.",
  authgroup: "Users in these groups (via the captive portal or VPN logins).",
};

const enabledToggle = { key: "enabled", inverted: false };
const common = {
  enabled: { key: "enabled", label: "Enabled", kind: "bool" } as FieldSpec,
  log: { key: "log", label: "Log matching traffic", kind: "bool", advanced: true } as FieldSpec,
};

export const RESOURCES: Record<ResourceKind, ResourceConfig> = {
  alias: {
    kind: "alias",
    title: "Aliases",
    noun: "alias",
    blurb: "Named lists of hosts, networks or ports that rules and NAT can refer to.",
    toggle: enabledToggle,
    movable: false,
    nameKey: "name",
    columns: [
      { label: "Name", value: (r) => cell(r, "name"), className: "strong" },
      { label: "Type", value: (r) => cell(r, "type") },
      { label: "Content", value: (r) => cell(r, "content").replace(/\n/g, ", "), className: "wrap" },
      { label: "Description", value: (r) => cell(r, "description"), className: "descr" },
    ],
    fields: [
      { key: "name", label: "Name", kind: "text", placeholder: "e.g. Printers", hint: "Letters, digits and underscores only." },
      { key: "type", label: "Type", kind: "select" },
      {
        key: "content",
        label: "Content",
        kind: "lines",
        hint: (v) => CONTENT_HINTS[v.type] ?? "One entry per line.",
        showIf: (v) => !["internal", "external"].includes(v.type),
      },
      { key: "proto", label: "IP version", kind: "multiselect", showIf: (v) => ["geoip", "asn"].includes(v.type) },
      { key: "interface", label: "Interface", kind: "select", showIf: (v) => v.type === "dynipv6host" },
      {
        key: "updatefreq",
        label: "Refresh every (days)",
        kind: "number",
        showIf: (v) => URL_TYPES.includes(v.type),
        placeholder: "e.g. 1",
      },
      { key: "path_expression", label: "JSON path", kind: "text", showIf: (v) => v.type === "urljson" },
      { key: "description", label: "Description", kind: "text" },
      { key: "categories", label: "Categories", kind: "multiselect", advanced: true },
      { key: "counters", label: "Collect statistics", kind: "bool", advanced: true },
      common.enabled,
    ],
    isBuiltin: (r) => /^(internal|external)/i.test(cell(r, "type")) || /^__/.test(cell(r, "name")),
    defaults: { type: "host", enabled: "1" },
  },
  group: {
    kind: "group",
    title: "Zones",
    noun: "zone",
    blurb:
      "Zones are OPNsense interface groups. Rules on a zone apply to every interface in it, and each zone is a row and column in the matrix.",
    toggle: null,
    movable: false,
    nameKey: "ifname",
    columns: [
      { label: "Zone", value: (r) => cell(r, "ifname"), className: "strong" },
      { label: "Interfaces", value: (r, ifs) => ifLabels(cell(r, "members"), ifs), className: "wrap" },
      { label: "Description", value: (r) => cell(r, "descr"), className: "descr" },
    ],
    fields: [
      { key: "ifname", label: "Name", kind: "text", placeholder: "e.g. Trusted", hint: "Up to 15 letters or digits, not ending in a digit." },
      { key: "members", label: "Interfaces", kind: "multiselect" },
      { key: "descr", label: "Description", kind: "text" },
      { key: "sequence", label: "Menu order", kind: "number", advanced: true, hint: "Lower numbers appear first in OPNsense's menu." },
      { key: "nogroup", label: "Hide from OPNsense's interface menu", kind: "bool", advanced: true },
    ],
    defaults: { sequence: "0" },
  },
  portForward: {
    kind: "portForward",
    title: "Port forward",
    noun: "port forward",
    blurb: "Destination NAT: send traffic arriving on the firewall to a host inside your network.",
    toggle: { key: "disabled", inverted: true },
    movable: true,
    nameKey: "descr",
    columns: [
      { label: "Interface", value: (r, ifs) => ifLabels(cell(r, "interface"), ifs) },
      { label: "Proto", value: (r) => (cell(r, "protocol") || "any").toUpperCase() },
      { label: "Source", value: (r) => not(r, "source.not") + withPort(cell(r, "source.network"), cell(r, "source.port")) },
      {
        label: "Destination",
        value: (r) => not(r, "destination.not") + withPort(cell(r, "destination.network"), cell(r, "destination.port")),
      },
      { label: "Redirect to", value: (r) => withPort(cell(r, "target"), cell(r, "local-port")), className: "strong" },
      { label: "Description", value: (r) => cell(r, "descr"), className: "descr" },
    ],
    fields: [
      { key: "descr", label: "Description", kind: "text", placeholder: "e.g. Web server" },
      { key: "interface", label: "Interfaces", kind: "multiselect", hint: "Usually WAN." },
      { key: "ipprotocol", label: "IP version", kind: "select", row: "proto" },
      { key: "protocol", label: "Protocol", kind: "select", row: "proto" },
      { key: "destination.network", label: "Incoming address", kind: "address", row: "dst", placeholder: "e.g. wanip" },
      { key: "destination.port", label: "Incoming port", kind: "text", row: "dst", placeholder: "e.g. 443" },
      { key: "target", label: "Forward to address", kind: "address", row: "tgt", placeholder: "e.g. 192.168.1.20" },
      { key: "local-port", label: "Forward to port", kind: "text", row: "tgt", placeholder: "same" },
      { key: "source.network", label: "Only from source", kind: "address", row: "src", placeholder: "any", advanced: true },
      { key: "source.port", label: "Source port", kind: "text", row: "src", placeholder: "any", advanced: true },
      { key: "source.not", label: "Match every source except this one", kind: "bool", advanced: true },
      { key: "destination.not", label: "Match every incoming address except this one", kind: "bool", advanced: true },
      { key: "pass", label: "Firewall rule", kind: "select", advanced: true, hint: "Pass lets the traffic through without adding a separate rule." },
      { key: "natreflection", label: "NAT reflection", kind: "select", advanced: true },
      { key: "category", label: "Categories", kind: "multiselect", advanced: true },
      common.log,
      { key: "disabled", label: "Enabled", kind: "boolInverted" },
    ],
    defaults: { disabled: "1", "destination.network": "wanip", ipprotocol: "inet", protocol: "tcp", pass: "pass" },
  },
  outbound: {
    kind: "outbound",
    title: "Outbound",
    noun: "outbound NAT rule",
    blurb: "Source NAT: rewrite the source address of traffic leaving an interface, usually to the WAN address.",
    toggle: enabledToggle,
    movable: true,
    nameKey: "description",
    columns: [
      { label: "Interface", value: (r, ifs) => ifLabels(cell(r, "interface"), ifs) },
      { label: "Source", value: (r) => not(r, "source_not") + withPort(cell(r, "source_net"), cell(r, "source_port")) },
      {
        label: "Destination",
        value: (r) => not(r, "destination_not") + withPort(cell(r, "destination_net"), cell(r, "destination_port")),
      },
      {
        label: "Translate to",
        value: (r) => (cell(r, "nonat") === "1" ? "No NAT" : cell(r, "target") || "Interface address"),
        className: "strong",
      },
      { label: "Description", value: (r) => cell(r, "description"), className: "descr" },
    ],
    fields: [
      { key: "description", label: "Description", kind: "text" },
      { key: "interface", label: "Interface", kind: "select", row: "if" },
      { key: "ipprotocol", label: "IP version", kind: "select", row: "if" },
      { key: "protocol", label: "Protocol", kind: "select", row: "if" },
      { key: "source_net", label: "Source", kind: "address", row: "src", placeholder: "e.g. lan" },
      { key: "source_port", label: "Source port", kind: "text", row: "src", placeholder: "any" },
      { key: "destination_net", label: "Destination", kind: "address", row: "dst", placeholder: "any" },
      { key: "destination_port", label: "Destination port", kind: "text", row: "dst", placeholder: "any" },
      { key: "nonat", label: "Do not NAT this traffic", kind: "bool" },
      {
        key: "target",
        label: "Translate to",
        kind: "address",
        row: "tgt",
        placeholder: "Interface address",
        showIf: (v) => v.nonat !== "1",
      },
      { key: "target_port", label: "Port", kind: "text", row: "tgt", placeholder: "any", showIf: (v) => v.nonat !== "1" },
      { key: "source_not", label: "Match every source except this one", kind: "bool", advanced: true },
      { key: "destination_not", label: "Match every destination except this one", kind: "bool", advanced: true },
      { key: "staticnatport", label: "Keep the source port (static port)", kind: "bool", advanced: true },
      { key: "categories", label: "Categories", kind: "multiselect", advanced: true },
      common.log,
      common.enabled,
    ],
    defaults: { enabled: "1", source_net: "any", destination_net: "any" },
  },
  oneToOne: {
    kind: "oneToOne",
    title: "One-to-one",
    noun: "one-to-one rule",
    blurb: "Map a whole external address to an internal one, in both directions.",
    toggle: enabledToggle,
    movable: true,
    nameKey: "description",
    columns: [
      { label: "Interface", value: (r, ifs) => ifLabels(cell(r, "interface"), ifs) },
      { label: "Type", value: (r) => cell(r, "type") },
      { label: "External", value: (r) => cell(r, "external"), className: "strong" },
      { label: "Internal", value: (r) => not(r, "source_not") + (cell(r, "source_net") || "any") },
      { label: "Destination", value: (r) => not(r, "destination_not") + (cell(r, "destination_net") || "any") },
      { label: "Description", value: (r) => cell(r, "description"), className: "descr" },
    ],
    fields: [
      { key: "description", label: "Description", kind: "text" },
      { key: "interface", label: "Interface", kind: "select", row: "if" },
      { key: "type", label: "Type", kind: "select", row: "if" },
      { key: "external", label: "External address", kind: "text", row: "map", placeholder: "e.g. 203.0.113.10" },
      { key: "source_net", label: "Internal address", kind: "address", row: "map", placeholder: "e.g. 192.168.1.10" },
      { key: "destination_net", label: "Only to destination", kind: "address", placeholder: "any", advanced: true },
      { key: "source_not", label: "Match every internal address except this one", kind: "bool", advanced: true },
      { key: "destination_not", label: "Match every destination except this one", kind: "bool", advanced: true },
      { key: "natreflection", label: "NAT reflection", kind: "select", advanced: true },
      { key: "categories", label: "Categories", kind: "multiselect", advanced: true },
      common.log,
      common.enabled,
    ],
    defaults: { enabled: "1", destination_net: "any" },
  },
};

/** Free-text match over every visible column. */
export function matchesSearch(cfg: ResourceConfig, row: Row, q: string, ifs: Record<string, string> = {}): boolean {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return cfg.columns.some((c) => c.value(row, ifs).toLowerCase().includes(needle));
}

/** Interface names from a new-item template's interface/members choices. */
export function interfaceNames(template: Row): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["interface", "members"]) {
    for (const o of optionEntries(template[key]) ?? []) if (o.value) out[o.value] = o.label;
  }
  return out;
}

export function rowId(row: Row): string | null {
  const u = row.uuid;
  return typeof u === "string" && /^[0-9a-f-]{36}$/i.test(u) ? u : null;
}
