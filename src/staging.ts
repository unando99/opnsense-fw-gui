/**
 * Local staging of rule changes. Edits are kept here, shown in the grid and matrix,
 * and only sent to the firewall when the user clicks Apply.
 */
import { normalizeRule, type PendingMark, type Rule, type Ruleset } from "./rules";

/** Mirrors `changes::Change` in the Rust backend. */
export type Change =
  | { kind: "add"; tempId: string; fields: RuleFields }
  | { kind: "update"; rule: string; fields: RuleFields }
  | { kind: "delete"; rule: string }
  | { kind: "toggle"; rule: string; enabled: boolean }
  | { kind: "moveBefore"; rule: string; before: string }
  | { kind: "moveToEnd"; rule: string; sequence: number };

/** OPNsense rule fields in their flat string form. */
export type RuleFields = Record<string, string>;

/** Fields the editor can change. Everything else on a rule is left as it is. */
export const EDITABLE_FIELDS = [
  "enabled",
  "action",
  "quick",
  "interface",
  "interfacenot",
  "direction",
  "ipprotocol",
  "protocol",
  "source_net",
  "source_not",
  "source_port",
  "destination_net",
  "destination_not",
  "destination_port",
  "log",
  "gateway",
  "sched",
  "description",
] as const;

export const DEFAULT_FIELDS: RuleFields = {
  enabled: "1",
  action: "pass",
  quick: "1",
  interface: "",
  interfacenot: "0",
  direction: "in",
  ipprotocol: "inet",
  protocol: "any",
  source_net: "any",
  source_not: "0",
  source_port: "",
  destination_net: "any",
  destination_not: "0",
  destination_port: "",
  log: "0",
  gateway: "",
  sched: "",
  description: "",
};

export interface Draft {
  rows: Rule[];
  changes: Change[];
  nextId: number;
}

export interface StagingContext {
  /** Interface group names, which sort between floating and interface rules. */
  groupNames: Set<string>;
  /** Display labels for networks and aliases, keyed by value (e.g. `lan` → "LAN net"). */
  labels: Map<string, string>;
  /** Interface names keyed by value (e.g. `opt1` → "IoT"). */
  interfaceLabels?: Map<string, string>;
  aliases: Set<string>;
}

export const emptyDraft = (rs: Ruleset): Draft => ({ rows: rs.rules, changes: [], nextId: 1 });
export const isTemp = (key: string) => key.startsWith("new-");

/** The rule's identity for the backend: its uuid, or a temporary id for a rule added in this draft. */
const ref = (r: Rule) => r.uuid ?? r.key;

export function fieldsOf(rule: Rule): RuleFields {
  const out: RuleFields = {};
  for (const f of EDITABLE_FIELDS) {
    const v = rule.raw[f];
    out[f] = v === undefined || v === null ? DEFAULT_FIELDS[f] : String(v);
  }
  return out;
}

/** OPNsense evaluates floating rules, then group rules, then interface rules. */
export function groupKey(rule: Rule, groupNames: Set<string>): string {
  if (rule.readOnly) return `auto:${rule.key}`;
  if (rule.interfaces.length !== 1 || rule.interfaceNot) return "1-floating";
  const only = rule.interfaces[0];
  return groupNames.has(only) ? `2-group:${only}` : "3-interface";
}

function mark(rule: Rule, m: PendingMark): Rule {
  const pending = new Set(rule.pending ?? []);
  pending.add(m);
  return { ...rule, pending: [...pending] };
}

function buildRow(fields: RuleFields, base: Record<string, unknown>, key: string, ctx: StagingContext): Rule {
  const raw: Record<string, unknown> = { ...base, ...fields };
  for (const side of ["source", "destination"] as const) {
    raw[`alias_meta_${side}_net`] = String(fields[`${side}_net`] || "any")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean)
      .map((v) => ({ value: v, "%value": ctx.labels.get(v) ?? v, isAlias: ctx.aliases.has(v) }));
  }
  raw["%interface"] = String(fields.interface || "")
    .split(",")
    .filter(Boolean)
    .map((v) => ctx.interfaceLabels?.get(v) ?? v.toUpperCase())
    .join(",");
  delete raw["%action"];
  const row = normalizeRule(raw, 0);
  return { ...row, key, uuid: isTemp(key) ? null : row.uuid, readOnly: false };
}

function insertAtGroupEnd(rows: Rule[], row: Rule, ctx: StagingContext): Rule[] {
  const g = groupKey(row, ctx.groupNames);
  let at = -1;
  rows.forEach((r, i) => {
    if (groupKey(r, ctx.groupNames) === g) at = i + 1;
  });
  if (at === -1) {
    // First rule in its group: place it before the first rule of a later group.
    at = rows.findIndex((r) => !r.readOnly && groupKey(r, ctx.groupNames) > g);
    if (at === -1) at = rows.length;
  }
  return [...rows.slice(0, at), row, ...rows.slice(at)];
}

export function addRule(d: Draft, fields: RuleFields, ctx: StagingContext): Draft {
  const key = `new-${d.nextId}`;
  const row = mark(buildRow({ ...DEFAULT_FIELDS, ...fields }, {}, key, ctx), "new");
  return {
    rows: insertAtGroupEnd(d.rows, row, ctx),
    changes: [...d.changes, { kind: "add", tempId: key, fields: { ...DEFAULT_FIELDS, ...fields } }],
    nextId: d.nextId + 1,
  };
}

/** Records edited fields. Only fields that differ from the rule's current values are sent. */
export function updateRule(d: Draft, key: string, fields: RuleFields, ctx: StagingContext): Draft {
  const idx = d.rows.findIndex((r) => r.key === key);
  if (idx === -1) return d;
  const current = d.rows[idx];
  const before = fieldsOf(current);
  const diff: RuleFields = {};
  for (const [k, v] of Object.entries(fields)) if (before[k] !== v) diff[k] = v;
  if (!Object.keys(diff).length) return d;

  let updated = buildRow({ ...before, ...diff }, current.raw, key, ctx);
  updated = { ...updated, pending: current.pending };
  updated = isTemp(key) ? updated : mark(updated, "edited");

  let rows = d.rows.slice();
  rows[idx] = updated;
  if (groupKey(updated, ctx.groupNames) !== groupKey(current, ctx.groupNames)) {
    // A different interface puts the rule in another section; OPNsense keeps its sequence,
    // so show it at the end of the new section until the firewall reports the real order.
    rows.splice(idx, 1);
    rows = insertAtGroupEnd(rows, updated, ctx);
  }

  let changes: Change[];
  if (isTemp(key)) {
    changes = d.changes.map((c) => (c.kind === "add" && c.tempId === key ? { ...c, fields: { ...c.fields, ...diff } } : c));
  } else {
    const existing = d.changes.find(
      (c): c is Extract<Change, { kind: "update" }> => c.kind === "update" && c.rule === key,
    );
    changes = existing
      ? d.changes.map((c) => (c === existing ? { ...existing, fields: { ...existing.fields, ...diff } } : c))
      : [...d.changes, { kind: "update", rule: key, fields: diff }];
  }
  return { ...d, rows, changes };
}

export function toggleRule(d: Draft, key: string, ctx: StagingContext): Draft {
  const rule = d.rows.find((r) => r.key === key);
  if (!rule || rule.readOnly) return d;
  if (isTemp(key)) return updateRule(d, key, { enabled: rule.enabled ? "0" : "1" }, ctx);
  const enabled = !rule.enabled;
  const rows = d.rows.map((r) =>
    r.key === key ? mark({ ...r, enabled, raw: { ...r.raw, enabled: enabled ? "1" : "0" } }, "toggled") : r,
  );
  const changes = d.changes.filter((c) => !(c.kind === "toggle" && c.rule === key));
  return { ...d, rows, changes: [...changes, { kind: "toggle", rule: key, enabled }] };
}

export function deleteRule(d: Draft, key: string): Draft {
  const rule = d.rows.find((r) => r.key === key);
  if (!rule || rule.readOnly) return d;
  if (isTemp(key)) {
    const touches = (c: Change) =>
      ("tempId" in c && c.tempId === key) || ("rule" in c && c.rule === key) || ("before" in c && c.before === key);
    return { ...d, rows: d.rows.filter((r) => r.key !== key), changes: d.changes.filter((c) => !touches(c)) };
  }
  return {
    ...d,
    rows: d.rows.map((r) => (r.key === key ? mark(r, "deleted") : r)),
    changes: [...d.changes, { kind: "delete", rule: key }],
  };
}

export type MoveResult = { ok: true; draft: Draft } | { ok: false; reason: string };

/**
 * Moves a rule so it sits before `beforeKey`, or to the end of its section when `beforeKey` is null.
 * Rules can only move within their section (floating, a group, or interfaces).
 */
export function moveRule(d: Draft, key: string, beforeKey: string | null, ctx: StagingContext): MoveResult {
  const rule = d.rows.find((r) => r.key === key);
  if (!rule || rule.readOnly) return { ok: false, reason: "Automatic rules can't be moved." };
  if (beforeKey === key) return { ok: true, draft: d };
  const g = groupKey(rule, ctx.groupNames);
  const rows = d.rows.filter((r) => r.key !== key);
  let at: number;
  let change: Change;
  if (beforeKey) {
    const target = rows.find((r) => r.key === beforeKey);
    if (!target || target.readOnly) return { ok: false, reason: "Rules can't be moved above automatic rules." };
    if (groupKey(target, ctx.groupNames) !== g) {
      return {
        ok: false,
        reason: "Rules can only be reordered within their section. Floating rules always come first, then groups, then interfaces.",
      };
    }
    at = rows.indexOf(target);
    change = { kind: "moveBefore", rule: ref(rule), before: ref(target) };
  } else {
    let last = -1;
    rows.forEach((r, i) => {
      if (groupKey(r, ctx.groupNames) === g) last = i;
    });
    at = last + 1;
    const maxSeq = Math.max(0, ...d.rows.map((r) => Number(r.raw.sequence) || 0));
    change = { kind: "moveToEnd", rule: ref(rule), sequence: Math.min(maxSeq + 100, 999999) };
  }
  const moved = isTemp(key) ? rule : mark(rule, "moved");
  return {
    ok: true,
    draft: { ...d, rows: [...rows.slice(0, at), moved, ...rows.slice(at)], changes: [...d.changes, change] },
  };
}

/** The ruleset as it will be once the draft is applied, for the matrix and filters. */
export function draftRuleset(rs: Ruleset, d: Draft): Ruleset {
  const rules = d.rows.filter((r) => !r.pending?.includes("deleted")).map((r, i) => ({ ...r, position: i + 1 }));
  return { ...rs, rules };
}

/** Rows for the grid: live rules plus deleted ones (shown struck through), numbered in evaluation order. */
export function draftRows(d: Draft): Rule[] {
  let n = 0;
  return d.rows.map((r) => (r.pending?.includes("deleted") ? { ...r, position: 0 } : { ...r, position: ++n }));
}

export function describeChange(c: Change, name: (ref: string) => string): string {
  switch (c.kind) {
    case "add":
      return `Add "${c.fields.description || "new rule"}"`;
    case "update":
      return `Edit ${name(c.rule)} (${Object.keys(c.fields).join(", ").replace(/_/g, " ")})`;
    case "delete":
      return `Delete ${name(c.rule)}`;
    case "toggle":
      return `${c.enabled ? "Enable" : "Disable"} ${name(c.rule)}`;
    case "moveBefore":
      return `Move ${name(c.rule)} above ${name(c.before)}`;
    case "moveToEnd":
      return `Move ${name(c.rule)} to the end of its section`;
  }
}
