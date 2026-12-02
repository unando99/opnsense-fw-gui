import { describe, expect, it } from "vitest";
import { normalizeRuleset } from "./rules";
import {
  addRule,
  deleteRule,
  draftRows,
  draftRuleset,
  emptyDraft,
  moveRule,
  toggleRule,
  updateRule,
  type StagingContext,
} from "./staging";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const rs = normalizeRuleset({
  rules: [
    { uuid: U(1), action: "pass", interface: "", sequence: "100", description: "floating" },
    { uuid: U(2), action: "pass", interface: "lan", sequence: "200", description: "lan A" },
    { uuid: U(3), action: "block", interface: "lan", sequence: "300", description: "lan B" },
    { action: "pass", interface: "lan", legacy: true, description: "automatic" },
  ],
  interfaces: { interfaces: { items: [{ value: "lan", label: "LAN", type: "interface" }] } },
  groups: [],
  categories: [],
});
const ctx: StagingContext = {
  groupNames: new Set(),
  labels: new Map([["lan", "LAN net"]]),
  interfaceLabels: new Map([["lan", "LAN"]]),
  aliases: new Set(),
};
const names = (d: ReturnType<typeof emptyDraft>) => d.rows.map((r) => r.description);

describe("staging", () => {
  it("adds a rule at the end of its section with a temp id", () => {
    const d = addRule(emptyDraft(rs), { interface: "lan", description: "new" }, ctx);
    expect(names(d)).toEqual(["floating", "lan A", "lan B", "new", "automatic"]);
    expect(d.changes).toEqual([{ kind: "add", tempId: "new-1", fields: expect.objectContaining({ interface: "lan" }) }]);
    expect(d.rows[3].interfaceLabels).toEqual(["LAN"]);
  });

  it("folds edits to a new rule into its add", () => {
    let d = addRule(emptyDraft(rs), { interface: "lan" }, ctx);
    d = updateRule(d, "new-1", { description: "renamed" }, ctx);
    expect(d.changes).toHaveLength(1);
    expect(d.changes[0]).toMatchObject({ kind: "add", fields: { description: "renamed" } });
  });

  it("sends only changed fields and merges repeated edits", () => {
    let d = updateRule(emptyDraft(rs), U(2), { description: "lan A", action: "block" }, ctx);
    d = updateRule(d, U(2), { log: "1" }, ctx);
    expect(d.changes).toEqual([{ kind: "update", rule: U(2), fields: { action: "block", log: "1" } }]);
    expect(d.rows[1].pending).toContain("edited");
  });

  it("moves an edited rule to its new section", () => {
    const d = updateRule(emptyDraft(rs), U(3), { interface: "" }, ctx);
    expect(names(d).slice(0, 2)).toEqual(["floating", "lan B"]);
  });

  it("toggles and deletes, and drops all changes for a deleted new rule", () => {
    let d = toggleRule(emptyDraft(rs), U(2), ctx);
    d = toggleRule(d, U(2), ctx);
    expect(d.changes).toEqual([{ kind: "toggle", rule: U(2), enabled: true }]);
    d = deleteRule(d, U(3));
    expect(draftRuleset(rs, d).rules.map((r) => r.description)).not.toContain("lan B");
    expect(draftRows(d).find((r) => r.key === U(3))?.position).toBe(0);
    let n = addRule(emptyDraft(rs), { interface: "lan" }, ctx);
    n = deleteRule(n, "new-1");
    expect(n.changes).toEqual([]);
  });

  it("reorders within a section and refuses to cross sections", () => {
    const up = moveRule(emptyDraft(rs), U(3), U(2), ctx);
    expect(up.ok && names(up.draft)).toEqual(["floating", "lan B", "lan A", "automatic"]);
    expect(up.ok && up.draft.changes).toEqual([{ kind: "moveBefore", rule: U(3), before: U(2) }]);

    const end = moveRule(emptyDraft(rs), U(2), null, ctx);
    expect(end.ok && names(end.draft)).toEqual(["floating", "lan B", "lan A", "automatic"]);
    expect(end.ok && end.draft.changes[0]).toEqual({ kind: "moveToEnd", rule: U(2), sequence: 400 });

    expect(moveRule(emptyDraft(rs), U(2), U(1), ctx).ok).toBe(false);
    expect(moveRule(emptyDraft(rs), U(2), "auto-3", ctx).ok).toBe(false);
  });
});
