/**
 * CSV export of the rule list and the import plan that compares a CSV to the
 * current rules. Imported changes go into the normal draft, so they are
 * reviewed and applied (with backup and undo) like hand-made edits.
 */
import type { Rule } from "./rules";
import {
  addRule,
  deleteRule,
  EDITABLE_FIELDS,
  fieldsOf,
  groupKey,
  moveRule,
  updateRule,
  type Draft,
  type RuleFields,
  type StagingContext,
} from "./staging";

/** Columns the import reads. `uuid` identifies existing rules; blank means a new rule. */
export const CSV_FIELDS = ["uuid", ...EDITABLE_FIELDS] as const;
/** Extra columns written for readability (for people and LLMs) and ignored on import. */
const INFO_FIELDS = ["position", "interface_names", "source_names", "destination_names"] as const;

const BOOL_FIELDS = new Set(["enabled", "quick", "interfacenot", "source_not", "destination_not", "log"]);
const ALLOWED: Record<string, string[]> = {
  action: ["pass", "block", "reject", "match"],
  direction: ["in", "out", "any"],
  ipprotocol: ["inet", "inet6", "inet46"],
};

/* ---------- CSV text ---------- */

export function quote(v: string): string {
  return /[",\r\n]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** RFC 4180 parser: quoted fields, doubled quotes, CRLF or LF line ends. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

export const endpointNames = (r: Rule, side: "source" | "destination") => {
  const ep = r[side];
  const names = ep.labels.join(" ");
  return (ep.not ? "not " : "") + (names || "any") + (ep.port ? ` port ${ep.port}` : "");
};

/** Every editable rule in evaluation order. Automatic rules are left out because they can't be changed. */
export function exportRulesCsv(rules: Rule[]): string {
  const header = [...CSV_FIELDS, ...INFO_FIELDS];
  const lines = [header.join(",")];
  for (const r of rules) {
    if (r.readOnly) continue;
    const f = fieldsOf(r);
    const values = [
      r.uuid ?? "",
      ...EDITABLE_FIELDS.map((k) => f[k] ?? ""),
      String(r.position),
      r.interfaceLabels.join(" ") || "any (floating)",
      endpointNames(r, "source"),
      endpointNames(r, "destination"),
    ];
    lines.push(values.map((v) => quote(String(v))).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

/* ---------- import plan ---------- */

export interface FieldDiff {
  field: string;
  from: string;
  to: string;
}

export interface ImportItem {
  id: string;
  kind: "add" | "update" | "delete" | "order";
  title: string;
  diffs: FieldDiff[];
  /** Selected unless the change is easy to make by accident (deletes). */
  defaultOn: boolean;
  /** Rule key for update/delete, file row index for add. */
  key?: string;
  row?: number;
  fields?: RuleFields;
  warnings: string[];
}

export interface ImportPlan {
  items: ImportItem[];
  /** Problems that stop rows from being used. */
  errors: string[];
  /** Rows the file contains, in file order (key of an existing rule, or `row:<n>` for a new one). */
  order: string[];
  rowCount: number;
}

function normalizeBool(v: string): string | null {
  const s = v.trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(s)) return "1";
  if (["0", "false", "no", "n", "off"].includes(s)) return "0";
  return null;
}

const ruleTitle = (r: Rule) => (r.description ? `"${r.description}"` : `rule ${r.position}`);

/**
 * Compares the CSV with the current rules. Rows are matched by uuid; rows
 * without one become new rules, and current rules missing from the file are
 * offered for deletion (unticked by default).
 */
export function planImport(text: string, rules: Rule[]): ImportPlan {
  const errors: string[] = [];
  const table = parseCsv(text);
  if (!table.length) return { items: [], errors: ["The file is empty."], order: [], rowCount: 0 };
  const header = table[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const missing = ["action", "interface"].filter((c) => col(c) === -1);
  if (missing.length) {
    return {
      items: [],
      errors: [`The first line must be a header with at least these columns: ${missing.join(", ")}. Export a CSV to see the format.`],
      order: [],
      rowCount: 0,
    };
  }
  const known = new Set<string>([...CSV_FIELDS, ...INFO_FIELDS]);
  const ignored = header.filter((h) => h && !known.has(h));
  if (ignored.length) errors.push(`Ignored unknown columns: ${ignored.join(", ")}.`);

  const editable = rules.filter((r) => !r.readOnly && !r.pending?.includes("deleted"));
  const byUuid = new Map(editable.map((r) => [r.uuid ?? r.key, r]));
  const seen = new Set<string>();
  const items: ImportItem[] = [];
  const order: string[] = [];

  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const get = (name: string) => (col(name) === -1 ? undefined : (cells[col(name)] ?? "").trim());
    const warnings: string[] = [];
    const fields: RuleFields = {};
    let bad = false;
    for (const f of EDITABLE_FIELDS) {
      const raw = get(f);
      if (raw === undefined) continue;
      let v = raw;
      // A blank switch or choice means "leave as is" (or the default for a new rule).
      if (raw === "" && (BOOL_FIELDS.has(f) || ALLOWED[f])) continue;
      if (BOOL_FIELDS.has(f)) {
        const b = normalizeBool(raw);
        if (b === null) {
          errors.push(`Line ${line}: ${f} must be 1 or 0, not "${raw}".`);
          bad = true;
          continue;
        }
        v = b;
      } else if (ALLOWED[f]) {
        v = raw.toLowerCase();
        if (!ALLOWED[f].includes(v)) {
          errors.push(`Line ${line}: ${f} must be one of ${ALLOWED[f].join(", ")}, not "${raw}".`);
          bad = true;
          continue;
        }
      } else if (f === "interface") {
        v = raw
          .split(/[,\s]+/)
          .filter(Boolean)
          .join(",");
      }
      fields[f] = v;
    }
    if (bad) return;

    const uuid = get("uuid") ?? "";
    const existing = uuid ? byUuid.get(uuid) : undefined;
    if (uuid && seen.has(uuid)) {
      errors.push(`Line ${line}: rule ${uuid} appears more than once; only the first is used.`);
      return;
    }
    if (existing) {
      seen.add(uuid);
      order.push(existing.key);
      const current = fieldsOf(existing);
      const diffs = Object.entries(fields)
        .filter(([k, v]) => (current[k] ?? "") !== v)
        .map(([field, to]) => ({ field, from: current[field] ?? "", to }));
      if (diffs.length) {
        items.push({
          id: `update:${existing.key}`,
          kind: "update",
          title: `Change ${ruleTitle(existing)}`,
          diffs,
          defaultOn: true,
          key: existing.key,
          fields: Object.fromEntries(diffs.map((d) => [d.field, d.to])),
          warnings,
        });
      }
    } else {
      if (uuid) warnings.push(`No current rule has id ${uuid}, so this row is added as a new rule.`);
      order.push(`row:${i}`);
      items.push({
        id: `add:${i}`,
        kind: "add",
        title: `Add "${fields.description || `line ${line}`}"`,
        diffs: Object.entries(fields)
          .filter(([, v]) => v !== "")
          .map(([field, to]) => ({ field, from: "", to })),
        defaultOn: true,
        row: i,
        fields,
        warnings,
      });
    }
  });

  for (const r of editable) {
    if (seen.has(r.uuid ?? r.key)) continue;
    items.push({
      id: `delete:${r.key}`,
      kind: "delete",
      title: `Delete ${ruleTitle(r)}`,
      diffs: [],
      defaultOn: false,
      key: r.key,
      warnings: ["This rule isn't in the file. Tick this only if the file is meant to be the complete rule list."],
    });
  }

  // Offer to reorder when existing rules appear in a different relative order.
  const currentOrder = editable.map((r) => r.key).filter((k) => order.includes(k));
  const fileOrder = order.filter((k) => !k.startsWith("row:"));
  const moved = fileOrder.filter((k, idx) => currentOrder[idx] !== k).length;
  const addsElsewhere = order.some((k, idx) => k.startsWith("row:") && idx < order.length - 1);
  if (moved || addsElsewhere) {
    items.push({
      id: "order",
      kind: "order",
      title: "Put rules in the file's order",
      diffs: [],
      defaultOn: true,
      warnings: [
        "Order only changes within each section: floating rules, then each zone, then interfaces. That's how OPNsense evaluates them.",
      ],
    });
  }

  return { items, errors, order, rowCount: table.length - 1 };
}

/** Longest increasing subsequence of positions: the rules that can stay where they are. */
function stayers(positions: number[]): Set<number> {
  const tails: number[] = [];
  const prev: number[] = new Array(positions.length).fill(-1);
  const tailIdx: number[] = [];
  positions.forEach((p, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tails[mid] < p) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = p;
    tailIdx[lo] = i;
    prev[i] = lo > 0 ? tailIdx[lo - 1] : -1;
  });
  const keep = new Set<number>();
  let k = tailIdx[tails.length - 1] ?? -1;
  while (k !== -1) {
    keep.add(k);
    k = prev[k];
  }
  return keep;
}

/** Applies the selected items to the draft. */
export function applyImport(d: Draft, plan: ImportPlan, selected: Set<string>, ctx: StagingContext): Draft {
  let draft = d;
  const rowKeys = new Map<string, string>();
  for (const item of plan.items) {
    if (!selected.has(item.id)) continue;
    if (item.kind === "add" && item.fields) {
      const key = `new-${draft.nextId}`;
      draft = addRule(draft, item.fields, ctx);
      rowKeys.set(`row:${item.row}`, key);
    } else if (item.kind === "update" && item.key && item.fields) {
      draft = updateRule(draft, item.key, item.fields, ctx);
    } else if (item.kind === "delete" && item.key) {
      draft = deleteRule(draft, item.key);
    }
  }
  if (!selected.has("order")) return draft;

  // Desired order, per section, of the rules that are in the draft.
  const desired = plan.order
    .map((k) => rowKeys.get(k) ?? k)
    .filter((k) => draft.rows.some((r) => r.key === k && !r.pending?.includes("deleted")));
  const sections = new Map<string, string[]>();
  for (const key of desired) {
    const r = draft.rows.find((x) => x.key === key)!;
    const g = groupKey(r, ctx.groupNames);
    sections.set(g, [...(sections.get(g) ?? []), key]);
  }
  for (const keys of sections.values()) {
    const pos = (k: string) => draft.rows.findIndex((r) => r.key === k);
    const keep = stayers(keys.map(pos));
    for (let i = keys.length - 1; i >= 0; i--) {
      if (keep.has(i)) continue;
      const res = moveRule(draft, keys[i], i + 1 < keys.length ? keys[i + 1] : null, ctx);
      if (res.ok) draft = res.draft;
    }
  }
  return draft;
}
