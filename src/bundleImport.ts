/**
 * Importing the aliases, zones and NAT files of an export ZIP. Each file is
 * compared with what's on the firewall and turned into a list of changes to
 * confirm one by one, like the rules import. Confirmed changes are saved through
 * the same API as the Aliases, Zones and NAT screens, after a configuration
 * backup that Undo restores.
 */
import type { FieldDiff } from "./csvRules";
import { parseCsv } from "./csvRules";
import { exportFields, exportValue, INTERFACE_FIELDS, LABEL_FIELDS, RESOURCE_FILES } from "./exportBundle";
import { fromApi, RESOURCES, rowEnabled, toApi, type FormValues, type ResourceKind, type Row } from "./resources";
import { readZip } from "./zip";

export interface SectionItem {
  id: string;
  section: ResourceKind;
  kind: "add" | "update" | "delete" | "order";
  title: string;
  diffs: FieldDiff[];
  defaultOn: boolean;
  /** Existing item for update/delete. */
  uuid?: string;
  /** File row index for add. */
  row?: number;
  /** Form values to set (changed fields only for updates). */
  values?: FormValues;
  warnings: string[];
}

export interface SectionPlan {
  section: ResourceKind;
  file: string;
  items: SectionItem[];
  errors: string[];
  /** Rows in file order: an existing uuid, or `row:<n>` for a new item. */
  order: string[];
  rowCount: number;
}

/** The files of an export ZIP, by name (lower case, without folders). */
export interface ExportBundle {
  rules?: string;
  sections: Partial<Record<ResourceKind, string>>;
}

export async function readExportZip(data: Uint8Array): Promise<ExportBundle> {
  const entries = await readZip(data);
  const dec = new TextDecoder();
  const byName = new Map(entries.map((e) => [e.name.split("/").pop()!.toLowerCase(), dec.decode(e.data)]));
  const bundle: ExportBundle = { rules: byName.get("rules.csv"), sections: {} };
  for (const f of RESOURCE_FILES) {
    const text = byName.get(f.file);
    if (text !== undefined) bundle.sections[f.kind] = text;
  }
  if (bundle.rules === undefined && !Object.keys(bundle.sections).length) {
    throw new Error("That ZIP has none of the export's files. Pick a ZIP made with Export, or a rules CSV.");
  }
  return bundle;
}

const BOOL_KINDS = new Set(["bool", "boolInverted"]);

function normalizeBool(v: string): string | null {
  const s = v.trim().toLowerCase();
  if (["1", "true", "yes", "y", "on"].includes(s)) return "1";
  if (["0", "false", "no", "n", "off", ""].includes(s)) return "0";
  return null;
}

/** Columns the import reads for a section: `enabled` plus every field except label-only ones. */
export function importColumns(kind: ResourceKind): string[] {
  return [...(RESOURCES[kind].toggle ? ["enabled"] : []), ...exportFields(kind).filter((f) => !LABEL_FIELDS.has(f.key)).map((f) => f.key)];
}

/** Current values of an item in export form, keyed like the import columns. */
function currentValues(kind: ResourceKind, row: Row): Record<string, string> {
  const cfg = RESOURCES[kind];
  const out: Record<string, string> = {};
  if (cfg.toggle) out.enabled = rowEnabled(cfg, row) ? "1" : "0";
  for (const f of exportFields(kind)) {
    if (LABEL_FIELDS.has(f.key)) continue;
    const v = exportValue(kind, row, f.key);
    out[f.key] = BOOL_KINDS.has(f.kind) ? (normalizeBool(v) ?? v) : v;
  }
  return out;
}

const itemName = (kind: ResourceKind, values: Record<string, string>, fallback: string) => {
  const cfg = RESOURCES[kind];
  const name = values[cfg.nameKey];
  return name ? `${cfg.noun} "${name}"` : `${cfg.noun} ${fallback}`;
};

/** Compares one section's CSV with the firewall's current items. */
export function planSection(kind: ResourceKind, text: string, rows: Row[]): SectionPlan {
  const cfg = RESOURCES[kind];
  const file = RESOURCE_FILES.find((f) => f.kind === kind)!.file;
  const empty = (errors: string[]): SectionPlan => ({ section: kind, file, items: [], errors, order: [], rowCount: 0 });
  const table = parseCsv(text);
  if (!table.length) return empty([`${file} is empty.`]);
  const header = table[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name.toLowerCase());
  const columns = importColumns(kind).filter((c) => col(c) !== -1);
  if (!columns.length) return empty([`${file} has none of the expected columns. Export again to see the format.`]);

  const fieldKind = new Map(cfg.fields.map((f) => [f.key, f.kind]));
  const builtin = (r: Row) => !!cfg.isBuiltin?.(r);
  const byUuid = new Map(rows.map((r) => [String(r.uuid ?? ""), r]));
  // Aliases and zones have unique names, so a row without a uuid can still match by name.
  const byName = kind === "alias" || kind === "group" ? new Map(rows.map((r) => [currentValues(kind, r)[cfg.nameKey], r])) : null;
  const seen = new Set<string>();
  const items: SectionItem[] = [];
  const errors: string[] = [];
  const order: string[] = [];

  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const get = (name: string) => (col(name) === -1 ? undefined : (cells[col(name)] ?? "").trim());
    const values: Record<string, string> = {};
    let bad = false;
    for (const c of columns) {
      let v = get(c) ?? "";
      const fk = c === "enabled" ? "bool" : fieldKind.get(c);
      if (fk && BOOL_KINDS.has(fk)) {
        const b = normalizeBool(v);
        if (b === null) {
          errors.push(`${file} line ${line}: ${c} must be 1 or 0, not "${v}".`);
          bad = true;
          continue;
        }
        v = b;
      } else if (fk === "lines") {
        v = v.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean).join(", ");
      } else if (INTERFACE_FIELDS.has(c)) {
        v = v.split(/[,\s]+/).filter(Boolean).join(",");
      }
      values[c] = v;
    }
    if (bad) return;

    const uuid = get("uuid") ?? "";
    let existing = uuid ? byUuid.get(uuid) : undefined;
    if (!existing && byName && values[cfg.nameKey]) existing = byName.get(values[cfg.nameKey]);
    const key = existing ? String(existing.uuid ?? "") : "";
    if (existing && seen.has(key)) {
      errors.push(`${file} line ${line}: ${itemName(kind, values, key)} appears more than once; only the first is used.`);
      return;
    }
    if (existing) {
      seen.add(key);
      order.push(key);
      if (builtin(existing)) return; // built-in aliases can't be changed
      const current = currentValues(kind, existing);
      const diffs = columns.filter((c) => (current[c] ?? "") !== values[c]).map((c) => ({ field: c, from: current[c] ?? "", to: values[c] }));
      if (diffs.length) {
        items.push({
          id: `${kind}:update:${key}`,
          section: kind,
          kind: "update",
          title: `Change ${itemName(kind, current, `at position ${order.length}`)}`,
          diffs,
          defaultOn: true,
          uuid: key,
          values: Object.fromEntries(diffs.map((d) => [d.field, d.to])),
          warnings: [],
        });
      }
    } else {
      order.push(`row:${i}`);
      items.push({
        id: `${kind}:add:${i}`,
        section: kind,
        kind: "add",
        title: `Add ${itemName(kind, values, `from line ${line}`)}`,
        diffs: columns.filter((c) => values[c] !== "").map((c) => ({ field: c, from: "", to: values[c] })),
        defaultOn: true,
        row: i,
        values,
        warnings: uuid ? [`Nothing on the firewall has id ${uuid}, so this is added as new.`] : [],
      });
    }
  });

  for (const r of rows) {
    const key = String(r.uuid ?? "");
    if (!key || seen.has(key) || builtin(r)) continue;
    items.push({
      id: `${kind}:delete:${key}`,
      section: kind,
      kind: "delete",
      title: `Delete ${itemName(kind, currentValues(kind, r), key)}`,
      diffs: [],
      defaultOn: false,
      uuid: key,
      warnings: ["This isn't in the file. Tick this only if the file is meant to be the complete list."],
    });
  }

  if (cfg.movable) {
    const current = rows.map((r) => String(r.uuid ?? "")).filter((k) => order.includes(k));
    const fileOrder = order.filter((k) => !k.startsWith("row:"));
    const moved = fileOrder.some((k, idx) => current[idx] !== k);
    const addsElsewhere = order.some((k, idx) => k.startsWith("row:") && order.slice(idx + 1).some((x) => !x.startsWith("row:")));
    if (moved || addsElsewhere) {
      items.push({
        id: `${kind}:order`,
        section: kind,
        kind: "order",
        title: `Put ${cfg.title.toLowerCase()} rules in the file's order`,
        diffs: [],
        defaultOn: true,
        warnings: [],
      });
    }
  }

  return { section: kind, file, items, errors, order, rowCount: table.length - 1 };
}

/**
 * Moves needed so `desired` appears in that relative order, given the current
 * order. Works from the end: each item only moves if it isn't already above
 * the next one, so items already in place stay put.
 */
export function orderMoves(current: string[], desired: string[]): { uuid: string; before: string }[] {
  const list = [...current];
  const moves: { uuid: string; before: string }[] = [];
  for (let i = desired.length - 2; i >= 0; i--) {
    const a = list.indexOf(desired[i]);
    const b = list.indexOf(desired[i + 1]);
    if (a === -1 || b === -1 || a < b) continue;
    list.splice(a, 1);
    list.splice(list.indexOf(desired[i + 1]), 0, desired[i]);
    moves.push({ uuid: desired[i], before: desired[i + 1] });
  }
  return moves;
}

/** Converts an import row's export-form values to the screen's form values. */
export function toFormValues(kind: ResourceKind, values: Record<string, string>): FormValues {
  const cfg = RESOURCES[kind];
  const out: FormValues = {};
  for (const [k, v] of Object.entries(values)) {
    if (k === "enabled" && cfg.toggle) {
      // Form values hold "Enabled" for both stored forms (enabled and the inverted disabled).
      out[cfg.toggle.key] = v;
      continue;
    }
    const f = cfg.fields.find((x) => x.key === k);
    out[k] = f?.kind === "lines" ? v.split(/\s*,\s*/).filter(Boolean).join("\n") : v;
  }
  return out;
}

export interface SectionApi {
  configCheckpoint: () => Promise<string | null>;
  get: (kind: ResourceKind, uuid: string | null) => Promise<Row>;
  search: (kind: ResourceKind) => Promise<Row[]>;
  save: (kind: ResourceKind, uuid: string | null, fields: Row) => Promise<string>;
  remove: (kind: ResourceKind, uuid: string) => Promise<void>;
  move: (kind: ResourceKind, uuid: string, before: string) => Promise<void>;
  apply: (kind: ResourceKind) => Promise<void>;
}

export interface SectionResult {
  backup: string | null;
  done: number;
  errors: string[];
}

/** Aliases first (zones, NAT and rules refer to them), then zones, then NAT. */
const APPLY_ORDER: ResourceKind[] = ["alias", "group", "portForward", "outbound", "oneToOne"];

/** Saves the selected changes, then makes each changed section take effect. */
export async function applySections(plans: SectionPlan[], selected: Set<string>, io: SectionApi): Promise<SectionResult> {
  const chosen = plans.filter((p) => p.items.some((i) => selected.has(i.id)));
  const result: SectionResult = { backup: null, done: 0, errors: [] };
  if (!chosen.length) return result;
  try {
    result.backup = await io.configCheckpoint();
  } catch {
    result.backup = null;
  }
  const nat = new Set<ResourceKind>(["portForward", "outbound", "oneToOne"]);
  let natTouched = false;
  for (const kind of APPLY_ORDER) {
    const plan = chosen.find((p) => p.section === kind);
    if (!plan) continue;
    const cfg = RESOURCES[kind];
    const rowUuids = new Map<string, string>();
    let touched = false;
    const run = async (item: SectionItem, what: () => Promise<void>) => {
      try {
        await what();
        result.done++;
        touched = true;
      } catch (e) {
        const msg = e && typeof e === "object" && "message" in e ? String((e as { message: unknown }).message) : String(e);
        result.errors.push(`${item.title}: ${msg}`);
      }
    };
    for (const item of plan.items) {
      if (!selected.has(item.id) || item.kind === "order") continue;
      if (item.kind === "delete" && item.uuid) {
        await run(item, () => io.remove(kind, item.uuid!));
      } else if (item.values) {
        await run(item, async () => {
          const uuid = item.kind === "update" ? item.uuid! : null;
          const base = fromApi(cfg.fields, await io.get(kind, uuid)).values;
          // New items start from the firewall's defaults plus the screen's, like the Add form.
          const values = { ...base, ...(uuid ? {} : cfg.defaults), ...toFormValues(kind, item.values!) };
          const saved = await io.save(kind, uuid, toApi(cfg.fields, values));
          if (item.row !== undefined) rowUuids.set(`row:${item.row}`, saved);
        });
      }
    }
    const orderItem = plan.items.find((i) => i.kind === "order");
    if (orderItem && selected.has(orderItem.id)) {
      await run(orderItem, async () => {
        const current = (await io.search(kind)).map((r) => String(r.uuid ?? ""));
        const desired = plan.order.map((k) => rowUuids.get(k) ?? k).filter((k) => current.includes(k));
        for (const m of orderMoves(current, desired)) await io.move(kind, m.uuid, m.before);
      });
    }
    if (!touched) continue;
    if (nat.has(kind)) natTouched = true;
    else {
      try {
        await io.apply(kind);
      } catch (e) {
        result.errors.push(`Applying ${cfg.title.toLowerCase()}: ${String((e as { message?: unknown })?.message ?? e)}`);
      }
    }
  }
  if (natTouched) {
    try {
      await io.apply("portForward"); // every NAT list takes effect through the filter reload
    } catch (e) {
      result.errors.push(`Applying NAT: ${String((e as { message?: unknown })?.message ?? e)}`);
    }
  }
  return result;
}
