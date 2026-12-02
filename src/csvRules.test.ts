import { describe, expect, it } from "vitest";
import { applyImport, exportRulesCsv, parseCsv, planImport } from "./csvRules";
import { normalizeRuleset } from "./rules";
import { emptyDraft, type StagingContext } from "./staging";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rs = normalizeRuleset({
  rules: [
    { uuid: U(1), action: "pass", interface: "lan", sequence: "100", description: "lan A", enabled: "1" },
    { uuid: U(2), action: "block", interface: "lan", sequence: "200", description: "lan B, \"quoted\"", enabled: "1" },
    { uuid: U(3), action: "pass", interface: "lan", sequence: "300", description: "lan C", enabled: "1" },
    { action: "pass", interface: "lan", legacy: true, description: "automatic" },
  ],
  interfaces: { interfaces: { items: [{ value: "lan", label: "LAN", type: "interface" }] } },
  groups: [],
  categories: [],
});
const ctx: StagingContext = { groupNames: new Set(), labels: new Map(), interfaceLabels: new Map(), aliases: new Set() };

describe("CSV", () => {
  it("round-trips with quoting and skips automatic rules", () => {
    const csv = exportRulesCsv(rs.rules);
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(4);
    expect(rows[2][rows[0].indexOf("description")]).toBe('lan B, "quoted"');
    expect(planImport(csv, rs.rules).items).toEqual([]);
  });

  it("plans edits, adds, deletes and order, then applies the selected ones", () => {
    const rows = parseCsv(exportRulesCsv(rs.rules));
    const h = rows[0];
    const at = (_r: string[], c: string) => h.indexOf(c);
    // Edit lan B to pass, drop lan A, put lan C first, add a new rule in the middle.
    const b = rows[2].slice();
    b[at(b, "action")] = "pass";
    const c = rows[3];
    const added = h.map((col) => ({ action: "reject", interface: "lan", description: "new one" })[col] ?? "");
    const csv = [h, c, added, b].map((r) => r.map((v) => (v.includes(",") || v.includes('"') ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\n");
    const plan = planImport(csv, rs.rules);
    expect(plan.errors).toEqual([]);
    expect(plan.items.map((i) => i.kind).sort()).toEqual(["add", "delete", "order", "update"]);
    const del = plan.items.find((i) => i.kind === "delete")!;
    expect(del.defaultOn).toBe(false);

    const selected = new Set(plan.items.filter((i) => i.defaultOn).map((i) => i.id));
    const d = applyImport(emptyDraft(rs), plan, selected, ctx);
    const live = d.rows.filter((r) => !r.pending?.includes("deleted")).map((r) => r.description);
    expect(live).toEqual(["lan A", "lan C", "new one", 'lan B, "quoted"', "automatic"]);
    expect(d.rows.find((r) => r.description.startsWith("lan B"))!.action).toBe("pass");
  });

  it("reports bad values with line numbers", () => {
    const plan = planImport("action,interface,enabled\nallow,lan,1\npass,lan,maybe\n", rs.rules);
    expect(plan.errors.join(" ")).toMatch(/Line 2: action/);
    expect(plan.errors.join(" ")).toMatch(/Line 3: enabled/);
  });
});
