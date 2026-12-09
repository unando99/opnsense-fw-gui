/**
 * "Export everything": the rules plus the aliases, zones, interfaces and NAT
 * they depend on, as one ZIP of CSV files. Only rules.csv is read back by
 * Import; the rest is there so the whole policy can be reviewed in one place
 * (in a spreadsheet, a diff tool or an LLM).
 */
import { endpointNames, exportRulesCsv, quote } from "./csvRules";
import { buildMatrix, cellKey, FIREWALL_ZONE, type Zone } from "./matrix";
import { aliasResolver, formatCidr, interfaceSubnets, type Cidr } from "./netaddr";
import { cell, RESOURCES, rawValue, rowEnabled, type ResourceKind, type Row } from "./resources";
import type { Rule, Ruleset } from "./rules";
import { createZip, readZip } from "./zip";

export interface ExportFile {
  name: string;
  contents: string;
}

export interface ExportInput {
  firewallName: string;
  /** The rules as shown, including staged changes. */
  ruleset: Ruleset;
  /** Number of staged changes that aren't on the firewall yet. */
  pendingChanges: number;
  /** Rows from each resource's search endpoint. */
  resources: Partial<Record<ResourceKind, Row[]>>;
  /** Sections that couldn't be read, with the reason (usually a missing API privilege). */
  failed: Partial<Record<ResourceKind, string>>;
  when?: Date;
}

/** File name and contents for each NAT/alias/zone section. */
const RESOURCE_FILES: { kind: ResourceKind; file: string; what: string }[] = [
  { kind: "alias", file: "aliases.csv", what: "Aliases: named host, network and port lists used by rules and NAT" },
  { kind: "group", file: "zones.csv", what: "Zones (OPNsense interface groups) and the interfaces in each" },
  { kind: "portForward", file: "nat-port-forward.csv", what: "Port forwards (destination NAT), in evaluation order" },
  { kind: "outbound", file: "nat-outbound.csv", what: "Outbound NAT (source NAT) rules, in evaluation order" },
  { kind: "oneToOne", file: "nat-one-to-one.csv", what: "One-to-one NAT rules, in evaluation order" },
];

/** Fields whose values are interface ids, which get an extra `_names` column. */
const INTERFACE_FIELDS = new Set(["interface", "members"]);
/** Fields that hold category uuids; their labels are more useful. */
const LABEL_FIELDS = new Set(["categories", "category"]);

const csvLine = (values: string[]) => values.map((v) => quote(v)).join(",");
const csv = (header: string[], rows: string[][]) => [header, ...rows].map(csvLine).join("\r\n") + "\r\n";
const nets = (list: Cidr[] | undefined) => (list ?? []).map(formatCidr).join(" ");

function interfaceLabels(rs: Ruleset): Map<string, string> {
  return new Map(rs.interfaces.map((i) => [i.value, i.label]));
}

const ruleRef = (r: Rule) =>
  `#${r.position} ${r.action}${r.description ? ` "${r.description}"` : ""}${r.enabled ? "" : " (disabled)"}`;

interface Extra {
  header: string;
  value: (row: Row) => string;
}

/** One CSV per resource: uuid, enabled, then each editable field with its stored value. */
export function resourceCsv(kind: ResourceKind, rows: Row[], ifLabels: Map<string, string>, extras: Extra[] = []): string {
  const cfg = RESOURCES[kind];
  const fields = cfg.fields.filter((f) => f.key !== cfg.toggle?.key);
  const header = [
    ...(cfg.movable ? ["position"] : []),
    "uuid",
    ...(cfg.toggle ? ["enabled"] : []),
    ...fields.flatMap((f) => (INTERFACE_FIELDS.has(f.key) ? [f.key, `${f.key}_names`] : [f.key])),
    ...extras.map((e) => e.header),
  ];
  const ifName = (id: string) => ifLabels.get(id) ?? id;
  const lines = rows.map((row, i) => [
    ...(cfg.movable ? [String(i + 1)] : []),
    String(row.uuid ?? ""),
    ...(cfg.toggle ? [rowEnabled(cfg, row) ? "1" : "0"] : []),
    ...fields.flatMap((f) => {
      const v = LABEL_FIELDS.has(f.key) ? cell(row, f.key) : rawValue(row, f.key);
      const flat = f.kind === "lines" ? v.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).join(", ") : v;
      if (!INTERFACE_FIELDS.has(f.key)) return [flat];
      const ids = flat.split(",").map((s) => s.trim()).filter(Boolean);
      return [ids.join(","), ids.map(ifName).join(", ")];
    }),
    ...extras.map((e) => e.value(row)),
  ]);
  return csv(header, lines);
}

/** Rules OPNsense adds itself (anti-lockout, NAT-associated, defaults). They can't be edited but do affect traffic. */
export function automaticRulesCsv(rules: Rule[]): string {
  const header = ["position", "enabled", "action", "interface_names", "direction", "ipprotocol", "protocol", "source", "destination", "description"];
  const rows = rules
    .filter((r) => r.readOnly)
    .map((r) => [
      String(r.position),
      r.enabled ? "1" : "0",
      String(r.action),
      r.interfaceLabels.join(" ") || "any (floating)",
      r.direction,
      r.ipVersion,
      r.protocol || "any",
      endpointNames(r, "source"),
      endpointNames(r, "destination"),
      r.description,
    ]);
  return csv(header, rows);
}

/** The zone matrix as one row per source/destination pair. */
export function matrixCsv(rs: Ruleset): string {
  const m = buildMatrix(rs);
  const label = (z: Zone) => (z.id === FIREWALL_ZONE ? "This Firewall" : z.label);
  const rows: string[][] = [];
  for (const from of m.sources) {
    for (const to of m.destinations) {
      const c = m.cells.get(cellKey(from.id, to.id));
      if (!c) continue;
      rows.push([
        label(from),
        label(to),
        c.verdict,
        c.decidingRule ? ruleRef(c.decidingRule) : c.isDefault ? "default block (no rule matches)" : "",
        c.exceptions.map(ruleRef).join("; "),
      ]);
    }
  }
  return csv(["from_zone", "to_zone", "verdict", "decided_by", "exceptions"], rows);
}

export function interfacesCsv(rs: Ruleset): string {
  const subnets = interfaceSubnets(rs.interfaceInfo ?? []);
  const rows = rs.interfaces
    .filter((i) => i.type === "interface")
    .map((i) => [
      i.value,
      i.label,
      nets(subnets.get(i.value)),
      rs.groups.filter((g) => g.members.includes(i.value)).map((g) => g.name).join(", "),
    ]);
  return csv(["id", "name", "networks", "zones"], rows);
}

function readme(input: ExportInput, files: { file: string; what: string }[], when: Date): string {
  const lines = [
    `OPNsense export of "${input.firewallName}"`,
    `Made ${when.toISOString().replace("T", " ").slice(0, 19)} UTC by OPNsense Rules.`,
    "",
  ];
  if (input.pendingChanges) {
    lines.push(
      `NOTE: the rules include ${input.pendingChanges} staged change${input.pendingChanges === 1 ? "" : "s"} that ${input.pendingChanges === 1 ? "hasn't" : "haven't"} been applied to the firewall yet.`,
      "",
    );
  }
  const failed = Object.entries(input.failed);
  if (failed.length) {
    lines.push("Missing sections (the API key may lack the privilege to read them):");
    for (const [kind, why] of failed) lines.push(`  - ${RESOURCES[kind as ResourceKind].title}: ${why}`);
    lines.push("");
  }
  lines.push("Files:");
  for (const f of files) lines.push(`  ${f.file.padEnd(22)} ${f.what}`);
  lines.push(
    "",
    "How OPNsense uses these, in order:",
    "  1. Port forwards and one-to-one NAT rewrite the destination of incoming traffic.",
    "  2. Filter rules are checked: floating rules, then zone (interface group) rules,",
    "     then the rules of the interface the traffic arrives on. The first matching",
    "     quick rule wins; traffic no rule passes is blocked.",
    "  3. Outbound NAT and one-to-one NAT rewrite the source of traffic leaving an interface.",
    "",
    "Only rules.csv can be read back with Import (the ZIP itself also works); the other",
    "files are for reference. Columns ending in _names are readable labels and are",
    "ignored on import.",
  );
  return lines.join("\r\n") + "\r\n";
}

export function buildExportFiles(input: ExportInput): ExportFile[] {
  const rs = input.ruleset;
  const when = input.when ?? new Date();
  const ifLabels = interfaceLabels(rs);
  const subnets = interfaceSubnets(rs.interfaceInfo ?? []);
  const out: { file: string; what: string; contents: string }[] = [
    { file: "rules.csv", what: "Firewall rules you can edit, in evaluation order (importable)", contents: exportRulesCsv(rs.rules) },
    { file: "automatic-rules.csv", what: "Rules OPNsense adds itself (read-only, but they still match traffic)", contents: automaticRulesCsv(rs.rules) },
    { file: "zone-matrix.csv", what: "What each zone may reach, as summarised by the zone matrix", contents: matrixCsv(rs) },
    { file: "interfaces.csv", what: "Interfaces, their networks and the zones they belong to", contents: interfacesCsv(rs) },
  ];

  const aliasRows = input.resources.alias ?? (input.failed.alias ? rs.aliasItems : undefined);
  const resolve = aliasResolver(aliasRows ?? rs.aliasItems ?? [], subnets);
  const aliasUse = (name: string) =>
    rs.rules
      .filter((r) => [...r.source.values, ...r.destination.values, ...r.source.aliases, ...r.destination.aliases].includes(name))
      .map((r) => `#${r.position}`);
  const extras: Partial<Record<ResourceKind, Extra[]>> = {
    alias: [
      {
        header: "resolves_to",
        value: (row) => {
          const res = resolve(String(row.name ?? ""));
          if (!res) return "";
          return nets(res.cidrs) + (res.complete ? "" : res.cidrs.length ? " (+ entries resolved by the firewall)" : "");
        },
      },
      { header: "used_by_rules", value: (row) => [...new Set(aliasUse(String(row.name ?? "")))].join(" ") },
    ],
    group: [
      {
        header: "networks",
        value: (row) =>
          rawValue(row, "members")
            .split(",")
            .map((m) => nets(subnets.get(m.trim())))
            .filter(Boolean)
            .join(" "),
      },
    ],
  };

  for (const spec of RESOURCE_FILES) {
    const rows = spec.kind === "alias" ? aliasRows : input.resources[spec.kind];
    if (!rows) continue;
    out.push({ file: spec.file, what: spec.what, contents: resourceCsv(spec.kind, rows, ifLabels, extras[spec.kind]) });
  }

  return [
    { name: "README.txt", contents: readme(input, out, when) },
    ...out.map((f) => ({ name: f.file, contents: f.contents })),
  ];
}

/** Packs the export into a ZIP, with a UTF-8 BOM on each CSV so spreadsheets read accents correctly. */
export function exportZip(files: ExportFile[], when = new Date()): Uint8Array {
  const enc = new TextEncoder();
  return createZip(
    files.map((f) => ({ name: f.name, data: enc.encode((f.name.endsWith(".csv") ? "﻿" : "") + f.contents) })),
    when,
  );
}

/** Pulls rules.csv out of an export ZIP, for Import. */
export async function rulesCsvFromZip(data: Uint8Array): Promise<string> {
  const entries = await readZip(data);
  const hit = entries.find((e) => e.name.split("/").pop()?.toLowerCase() === "rules.csv");
  if (!hit) throw new Error("That ZIP has no rules.csv. Pick a ZIP made with Export, or the rules CSV itself.");
  return new TextDecoder().decode(hit.data);
}
