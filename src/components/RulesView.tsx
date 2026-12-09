import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage, type ApplyReport, type Firewall, type NetworkOptions } from "../api";
import {
  defaultFilter,
  DIRECTION_LABELS,
  filterRules,
  IP_VERSION_LABELS,
  normalizeRuleset,
  type Endpoint,
  type Rule,
  type RuleFilter,
  type Ruleset,
} from "../rules";
import { cellKey, lostFirewallAccess } from "../matrix";
import {
  addRule,
  deleteRule,
  describeChange,
  draftRows,
  draftRuleset,
  emptyDraft,
  fieldsOf,
  groupKey,
  moveRule,
  toggleRule,
  updateRule,
  type Draft,
  type RuleFields,
  type StagingContext,
} from "../staging";
import { ChevronIcon, CloseIcon, CopyIcon, EditIcon, GripIcon, PlusIcon, RefreshIcon, SearchIcon, TrashIcon, WandIcon } from "./Icons";
import { applyImport, exportRulesCsv, type ImportPlan } from "../csvRules";
import { applySections, type SectionPlan } from "../bundleImport";
import { buildExportFiles, exportZip } from "../exportBundle";
import type { ResourceKind, Row } from "../resources";
import { ImportWizard } from "./ImportWizard";
import { ZoneWizard, type ZoneSetupResult } from "./ZoneWizard";
import { suggestsZoneSetup, zoneCandidates, type SharedRule } from "../zoneSetup";
import { RuleEditor } from "./RuleEditor";
import { RuleWizard } from "./RuleWizard";
import { NO_OPTIONS, parseRuleOptions, type RuleOptions } from "../ruleOptions";
import { ZoneMatrix } from "./ZoneMatrix";

type EditorState = { mode: "add"; initial?: RuleFields } | { mode: "edit" | "duplicate"; key: string };
type DropTarget = { key: string; after: boolean; ok: boolean; reason?: string };

const ACTIONS = ["pass", "block", "reject", "match"] as const;
const SCOPE_GROUPS: { type: string; label: string }[] = [
  { type: "any", label: "All" },
  { type: "floating", label: "Floating" },
  { type: "group", label: "Groups (zones)" },
  { type: "interface", label: "Interfaces" },
];

export function RulesView({ firewall }: { firewall: Firewall }) {
  const [ruleset, setRuleset] = useState<Ruleset | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<RuleFilter>(defaultFilter);
  const [selectedCell, setSelectedCell] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [networks, setNetworks] = useState<NetworkOptions | null>(null);
  const [ruleOptions, setRuleOptions] = useState<RuleOptions | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  /** `what` replaces the default banner text; `reapply` lists lists to reload after Undo. */
  const [lastApply, setLastApply] = useState<(ApplyReport & { what?: string; reapply?: ResourceKind[] }) | null>(null);
  const [undoState, setUndoState] = useState<"idle" | "confirm" | "running" | "done">("idle");
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [exportMenu, setExportMenu] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [ruleWizard, setRuleWizard] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem("collapsed-sections") ?? "{}");
    } catch {
      return {};
    }
  });
  const toggleSection = (id: string) =>
    setCollapsed((cur) => {
      const next = { ...cur, [id]: !cur[id] };
      try {
        localStorage.setItem("collapsed-sections", JSON.stringify(next));
      } catch {
        /* remembered for this session only */
      }
      return next;
    });
  const matrixOff = !!collapsed.matrixOff;
  /** Clicking the title bar collapses the card, unless the click was on one of its controls. */
  const headClick = (id: string) => (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, input, select, label, a")) return;
    toggleSection(id);
  };
  const collapseButton = (id: string, name: string) => (
    <button
      className={`icon-btn collapse-btn${collapsed[id] ? " is-collapsed" : ""}`}
      onClick={() => toggleSection(id)}
      aria-expanded={!collapsed[id]}
      aria-label={collapsed[id] ? `Expand ${name}` : `Collapse ${name}`}
      title={collapsed[id] ? `Expand ${name}` : `Collapse ${name}`}
    >
      <ChevronIcon />
    </button>
  );
  const [zoneWizard, setZoneWizard] = useState(false);
  const [zoneBusy, setZoneBusy] = useState(false);
  const [zoneError, setZoneError] = useState<string | null>(null);
  const [zoneRules, setZoneRules] = useState<SharedRule[] | null>(null);
  const zoneHintKey = `zone-hint-dismissed:${firewall.id}`;
  const [zoneHintDismissed, setZoneHintDismissed] = useState(() => {
    try {
      return localStorage.getItem(zoneHintKey) === "1";
    } catch {
      return false;
    }
  });
  const tbodyRef = useRef<HTMLTableSectionElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rs = normalizeRuleset(await api.loadRuleset(firewall.id));
      setRuleset(rs);
      setDraft(emptyDraft(rs));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [firewall.id]);

  useEffect(() => {
    setFilter(defaultFilter);
    setSelectedCell(null);
    setLastApply(null);
    setNetworks(null);
    setRuleOptions(null);
    void load();
  }, [load]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const ctx: StagingContext = useMemo(() => {
    const labels = new Map<string, string>();
    for (const section of Object.values(networks ?? {})) {
      for (const [v, l] of Object.entries(section.items ?? {})) labels.set(v, l);
    }
    for (const i of ruleset?.interfaces ?? []) if (!labels.has(i.value)) labels.set(i.value, i.label);
    return {
      groupNames: new Set([
        ...(ruleset?.groups ?? []).map((g) => g.name),
        ...(ruleset?.interfaces ?? []).filter((i) => i.type === "group").map((i) => i.value),
      ]),
      labels,
      interfaceLabels: new Map((ruleset?.interfaces ?? []).map((i) => [i.value, i.label])),
      aliases: new Set([...Object.keys(networks?.aliases?.items ?? {}), ...(ruleset?.aliases ?? [])]),
    };
  }, [networks, ruleset]);

  const working = useMemo(() => (ruleset && draft ? draftRuleset(ruleset, draft) : ruleset), [ruleset, draft]);
  const gridSet = useMemo(
    () => (ruleset && draft ? { ...ruleset, rules: draftRows(draft) } : ruleset),
    [ruleset, draft],
  );
  const visible = useMemo(() => (gridSet ? filterRules(gridSet, filter) : []), [gridSet, filter]);
  const pendingCount = draft?.changes.length ?? 0;
  const ruleName = (ref: string) => {
    const r = draft?.rows.find((x) => x.key === ref || x.uuid === ref);
    return r?.description ? `"${r.description}"` : `rule ${r?.position ?? ""}`.trim();
  };

  const openEditor = (state: EditorState) => {
    setEditor(state);
    loadNetworks();
  };

  const loadNetworks = () => {
    if (!networks) api.networkOptions(firewall.id).then(setNetworks, () => setNetworks({}));
    if (!ruleOptions) {
      api.ruleTemplate(firewall.id).then(
        (t) => setRuleOptions(parseRuleOptions(t)),
        () => setRuleOptions(NO_OPTIONS),
      );
    }
  };

  const ifName = (v: string) => ctx.interfaceLabels?.get(v) ?? ctx.labels.get(v) ?? v;

  const stageWizardRule = (fields: RuleFields, position: "top" | "bottom") => {
    if (!draft) return;
    const key = `new-${draft.nextId}`;
    let next = addRule(draft, fields, ctx);
    if (position === "top") {
      const row = next.rows.find((r) => r.key === key);
      const section = row && groupKey(row, ctx.groupNames);
      const first = next.rows.find((r) => !r.readOnly && r.key !== key && groupKey(r, ctx.groupNames) === section);
      if (first) {
        const res = moveRule(next, key, first.key, ctx);
        if (res.ok) next = res.draft;
      }
    }
    setDraft(next);
    setRuleWizard(false);
    setNotice("Rule staged. Review and apply when ready.");
  };

  const saveEditor = (fields: RuleFields) => {
    if (!draft || !editor) return;
    setDraft(editor.mode === "edit" ? updateRule(draft, editor.key, fields, ctx) : addRule(draft, fields, ctx));
    setEditor(null);
  };

  const editorInitial = (): RuleFields => {
    if (editor?.mode === "add" && editor.initial) return editor.initial;
    if (!editor || editor.mode === "add") {
      const scope = filter.scope.startsWith("__") ? "" : filter.scope;
      return { interface: scope } as RuleFields;
    }
    const r = draft?.rows.find((x) => x.key === editor.key);
    if (!r) return {} as RuleFields;
    const f = fieldsOf(r);
    return editor.mode === "duplicate" ? { ...f, description: f.description ? `${f.description} (copy)` : "" } : f;
  };

  /* Drag and drop with pointer events, which behave the same in every desktop webview. */
  const dropFor = (clientY: number, key: string): DropTarget | null => {
    const rows = Array.from(tbodyRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-key]") ?? []);
    for (const tr of rows) {
      const rect = tr.getBoundingClientRect();
      if (clientY < rect.bottom) {
        const after = clientY > rect.top + rect.height / 2;
        return checkDrop(key, tr.dataset.key!, after);
      }
    }
    const last = rows[rows.length - 1];
    return last ? checkDrop(key, last.dataset.key!, true) : null;
  };

  const resolveDrop = (key: string, targetKey: string, after: boolean) => {
    if (!draft) return null;
    if (!after) return { beforeKey: targetKey };
    // Dropping below a row means "before whatever follows it" in the full rule order.
    const idx = draft.rows.findIndex((r) => r.key === targetKey);
    const next = draft.rows.slice(idx + 1).find((r) => r.key !== key && !r.pending?.includes("deleted"));
    const target = draft.rows[idx];
    const sameSection = next && !next.readOnly && moveRule(draft, key, next.key, ctx).ok;
    if (sameSection) return { beforeKey: next!.key };
    // Last in its section: only valid if the target row is in the dragged rule's section.
    return target && moveRule(draft, key, target.key, ctx).ok ? { beforeKey: null } : { beforeKey: targetKey };
  };

  const checkDrop = (key: string, targetKey: string, after: boolean): DropTarget => {
    if (!draft) return { key: targetKey, after, ok: false };
    const r = resolveDrop(key, targetKey, after);
    const res = r ? moveRule(draft, key, r.beforeKey, ctx) : { ok: false as const, reason: "" };
    return { key: targetKey, after, ok: res.ok, reason: res.ok ? undefined : res.reason };
  };

  const startDrag = (e: React.PointerEvent, key: string) => {
    e.preventDefault();
    setDragKey(key);
    const move = (ev: PointerEvent) => setDrop(dropFor(ev.clientY, key));
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const target = dropFor(ev.clientY, key);
      setDrop(null);
      setDragKey(null);
      if (!target || !draft || target.key === key) return;
      if (!target.ok) {
        if (target.reason) setNotice(target.reason);
        return;
      }
      const r = resolveDrop(key, target.key, target.after);
      if (!r) return;
      setDraft((d) => {
        if (!d) return d;
        const res = moveRule(d, key, r.beforeKey, ctx);
        return res.ok ? res.draft : d;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const fileStem = (what: string) =>
    `${firewall.name.replace(/[^\w.-]+/g, "-")}-${what}-${new Date().toISOString().slice(0, 10)}`;
  const csvName = () => `${fileStem("rules")}.csv`;

  /** Rules plus aliases, zones, interfaces and NAT, as one ZIP of CSVs. */
  const exportEverything = async () => {
    if (!working) return;
    setExportMenu(false);
    setExporting(true);
    try {
      const kinds: ResourceKind[] = ["alias", "group", "portForward", "outbound", "oneToOne"];
      const results = await Promise.allSettled(kinds.map((k) => api.resourceSearch(firewall.id, k)));
      const resources: Partial<Record<ResourceKind, Row[]>> = {};
      const failed: Partial<Record<ResourceKind, string>> = {};
      results.forEach((r, i) => {
        if (r.status === "fulfilled") resources[kinds[i]] = r.value;
        else failed[kinds[i]] = errorMessage(r.reason);
      });
      const files = buildExportFiles({
        firewallName: firewall.name,
        ruleset: working,
        pendingChanges: draft?.changes.length ?? 0,
        resources,
        failed,
      });
      const path = await api.saveBinaryFile(`${fileStem("export")}.zip`, exportZip(files));
      if (path) {
        const missing = Object.keys(failed).length;
        setNotice(
          `Saved ${files.length - 1} files to ${path}` +
            (missing ? `. ${missing} section${missing === 1 ? "" : "s"} couldn't be read; see README.txt in the ZIP.` : ""),
        );
      }
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  const exportCsv = async () => {
    if (!working) return;
    setExportMenu(false);
    const csv = exportRulesCsv(working.rules);
    try {
      const path = await api.saveTextFile(csvName(), csv);
      if (path) setNotice(`Saved ${working.rules.filter((r) => !r.readOnly).length} rules to ${path}`);
    } catch (e) {
      try {
        await navigator.clipboard.writeText(csv);
        setNotice("Couldn't save the file, so the CSV was copied to the clipboard instead.");
      } catch {
        setNotice(errorMessage(e));
      }
    }
  };

  /** Saves and applies imported alias/zone/NAT changes, then stages the imported rule changes. */
  const importChanges = async (plan: ImportPlan | null, sections: SectionPlan[], selected: Set<string>) => {
    if (!draft || !ruleset) return;
    const id = firewall.id;
    const res = await applySections(sections, selected, {
      configCheckpoint: () => api.configCheckpoint(id),
      get: (k, uuid) => api.resourceGet(id, k, uuid),
      search: (k) => api.resourceSearch(id, k),
      save: (k, uuid, fields) => api.resourceSave(id, k, uuid, fields),
      remove: (k, uuid) => api.resourceDelete(id, k, uuid),
      move: (k, uuid, before) => api.resourceMove(id, k, uuid, before),
      apply: (k) => api.resourceApply(id, k),
    });
    let rs = ruleset;
    if (res.done) {
      // New aliases and zones change the matrix and the rule sections; keep the rules and draft as they are.
      try {
        const fresh = normalizeRuleset(await api.loadRuleset(id));
        rs = { ...fresh, rules: ruleset.rules };
        setRuleset(rs);
        api.networkOptions(id).then(setNetworks, () => undefined);
      } catch {
        /* the next reload picks them up */
      }
      const touched = new Set(sections.filter((sp) => sp.items.some((i) => selected.has(i.id))).map((sp) => sp.section));
      setLastApply({
        backup: res.backup,
        applied: res.done,
        reachable: true,
        what: `Imported ${res.done} alias, zone and NAT change${res.done === 1 ? "" : "s"}.`,
        reapply: (["alias", "group"] as ResourceKind[]).filter((k) => touched.has(k)),
      });
      setUndoState("idle");
    }
    let staged = 0;
    if (plan) {
      const newZones = sections.find((sp) => sp.section === "group")?.items.filter((i) => i.kind === "add" && selected.has(i.id)).map((i) => i.values?.ifname ?? "") ?? [];
      const newAliases = sections.find((sp) => sp.section === "alias")?.items.filter((i) => i.kind === "add" && selected.has(i.id)).map((i) => i.values?.name ?? "") ?? [];
      const importCtx: StagingContext = {
        ...ctx,
        groupNames: new Set([...ctx.groupNames, ...rs.groups.map((g) => g.name), ...newZones.filter(Boolean)]),
        aliases: new Set([...(ctx.aliases ?? []), ...newAliases.filter(Boolean)]),
      };
      const before = draft.changes.length;
      const next = applyImport(draft, plan, selected, importCtx);
      staged = next.changes.length - before;
      setDraft(next);
    }
    if (res.errors.length) {
      // Keep the wizard open with what went wrong; anything that worked is already saved.
      throw new Error(`${res.done} saved, ${res.errors.length} failed: ${res.errors.join(" · ")}`);
    }
    setImporting(false);
    setNotice(
      [res.done ? `${res.done} alias, zone and NAT changes applied.` : "", staged ? `${staged} rule changes staged; review and apply when ready.` : ""]
        .filter(Boolean)
        .join(" ") || "Nothing was changed.",
    );
  };

  const finishZones = async (result: ZoneSetupResult) => {
    setZoneBusy(true);
    setZoneError(null);
    try {
      for (const z of result.zones) {
        await api.resourceSave(firewall.id, "group", null, {
          ifname: z.name,
          members: z.members.join(","),
          descr: "Created by zone setup",
        });
      }
      await api.resourceApply(firewall.id, "group");
      setZoneRules(result.rules.map((r) => r.rule));
      setZoneWizard(false);
      await load();
    } catch (e) {
      setZoneError(errorMessage(e));
    } finally {
      setZoneBusy(false);
    }
  };

  // Once the reloaded ruleset knows the new zones, stage the zone rules in their section.
  useEffect(() => {
    if (!zoneRules || !draft || !ruleset) return;
    const names = new Set(zoneRules.map((r) => r.fields.interface));
    if (![...names].every((n) => ctx.groupNames.has(n))) return;
    let d = draft;
    for (const r of zoneRules) {
      d = addRule(d, r.fields, ctx);
      for (const key of r.replaces) d = deleteRule(d, key);
    }
    setDraft(d);
    setZoneRules(null);
    setNotice(
      zoneRules.length
        ? `Zones created. ${zoneRules.length} zone rules are staged; review and apply when ready.`
        : "Zones created. Your rules are unchanged.",
    );
  }, [zoneRules, draft, ruleset, ctx]);

  const showZoneHint = !!ruleset && !zoneHintDismissed && suggestsZoneSetup(ruleset);
  const dismissZoneHint = () => {
    setZoneHintDismissed(true);
    try {
      localStorage.setItem(zoneHintKey, "1");
    } catch {
      /* per-viewer convenience only */
    }
  };

  const lockout = useMemo(
    () => (reviewing && ruleset && working ? lostFirewallAccess(ruleset, working) : []),
    [reviewing, ruleset, working],
  );

  const apply = async () => {
    if (!draft) return;
    setApplying(true);
    setApplyError(null);
    try {
      const report = await api.applyChanges(firewall.id, draft.changes);
      setReviewing(false);
      setLastApply(report);
      setUndoState("idle");
      await load();
    } catch (e) {
      setApplyError(errorMessage(e));
    } finally {
      setApplying(false);
    }
  };

  const undo = async () => {
    if (!lastApply?.backup) return;
    setUndoState("running");
    try {
      await api.undoApply(firewall.id, lastApply.backup);
      for (const k of lastApply.reapply ?? []) await api.resourceApply(firewall.id, k);
      setUndoState("done");
      await load();
    } catch (e) {
      setUndoState("idle");
      setError(errorMessage(e));
    }
  };
  const protocols = useMemo(
    () => Array.from(new Set((gridSet?.rules ?? []).map((r) => r.protocol.toUpperCase()))).sort(),
    [gridSet],
  );
  const set = <K extends keyof RuleFilter>(k: K, v: RuleFilter[K]) => setFilter((f) => ({ ...f, [k]: v }));
  const filtered = JSON.stringify(filter) !== JSON.stringify(defaultFilter);
  const clearCell = () => {
    setSelectedCell(null);
    set("onlyKeys", undefined);
  };
  const clearAll = () => {
    setSelectedCell(null);
    setFilter(defaultFilter);
  };

  if (error && !ruleset) {
    return (
      <div className="card pad">
        <p className="error">{error}</p>
        <button className="btn" onClick={load}>
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="workspace">
      {lastApply && !lastApply.reachable && (
        <div className="banner error-banner">
          Changes were applied, but the app can no longer reach the firewall. If this computer was locked out,
          sign in to OPNsense from another network and restore the previous configuration under System ›
          Configuration › History{lastApply.backup ? ` (${lastApply.backup})` : ""}.
        </div>
      )}
      {lastApply && lastApply.reachable && (
        <div className="banner ok-banner">
          {undoState === "done" ? (
            <span>The previous configuration was restored.</span>
          ) : (
            <span>
              {lastApply.what ?? `Applied ${lastApply.applied} change${lastApply.applied === 1 ? "" : "s"}.`} The firewall is still reachable.
            </span>
          )}
          <span className="spacer" />
          {lastApply.backup && undoState === "idle" && (
            <button className="link" onClick={() => setUndoState("confirm")}>
              Undo last apply
            </button>
          )}
          {undoState === "confirm" && (
            <span className="confirm">
              Restore the whole configuration from before this apply?
              <button className="btn danger" onClick={undo}>
                Restore
              </button>
              <button className="btn" onClick={() => setUndoState("idle")}>
                Cancel
              </button>
            </span>
          )}
          {undoState === "running" && <span className="muted">Restoring…</span>}
          <button className="icon-btn" onClick={() => setLastApply(null)} aria-label="Dismiss">
            <CloseIcon />
          </button>
        </div>
      )}
      {showZoneHint && (
        <div className="banner zone-hint">
          <span>
            <b>{zoneCandidates(ruleset!).filter((c) => !c.internet && c.ruleCount > 0).length} interfaces</b> have their own rules
            and aren't in a zone. Grouping them into zones lets them share rules and makes the matrix easier to read.
          </span>
          <span className="spacer" />
          <button className="btn primary small" onClick={() => setZoneWizard(true)} disabled={pendingCount > 0}>
            Set up zones
          </button>
          <button className="icon-btn" onClick={dismissZoneHint} aria-label="Dismiss">
            <CloseIcon />
          </button>
        </div>
      )}
      {!matrixOff && (
        <section className={`card${collapsed.matrix ? " collapsed" : ""}`}>
          <header className="card-head clickable" onClick={headClick("matrix")}>
            {collapseButton("matrix", "zone matrix")}
            <h3>Zone matrix</h3>
            <span className="muted hint">Click a cell to see its rules</span>
            <span className="spacer" />
            {pendingCount > 0 && <span className="tag pending-tag">Showing unapplied changes</span>}
            <button
              className="btn small"
              onClick={() => setZoneWizard(true)}
              disabled={!ruleset || pendingCount > 0}
              title={pendingCount ? "Apply or discard your changes first" : "Group interfaces into zones"}
            >
              Zone setup
            </button>
            <button
              className="icon-btn"
              onClick={() => toggleSection("matrixOff")}
              title="Turn off the zone matrix. Bring it back with Show matrix above the rules."
              aria-label="Turn off the zone matrix"
            >
              <CloseIcon />
            </button>
            <button
              className="icon-btn"
              onClick={load}
              disabled={loading || pendingCount > 0}
              title={pendingCount ? "Apply or discard your changes before reloading" : "Reload from firewall"}
              aria-label="Reload from firewall"
            >
              <span className={loading ? "spin" : undefined}>
                <RefreshIcon />
              </span>
            </button>
          </header>
          {working ? (
            <ZoneMatrix
              ruleset={working}
              selected={selectedCell}
              onSelect={(cell, from, to) => {
                const key = cellKey(from.id, to.id);
                if (key === selectedCell) return clearCell();
                setSelectedCell(key);
                set("onlyKeys", { keys: cell.ruleKeys, label: `${from.label} → ${to.label}` });
              }}
            />
          ) : (
            <p className="muted pad">{loading ? "Loading rules…" : ""}</p>
          )}
        </section>
      )}

      <section className={`card rules-card${collapsed.rules ? " collapsed" : ""}`}>
        <header className="card-head clickable" onClick={headClick("rules")}>
          {collapseButton("rules", "rules")}
          <h3>Rules</h3>
          {filter.onlyKeys && (
            <span className="filter-chip">
              {filter.onlyKeys.label}
              <button onClick={clearCell} aria-label="Clear zone filter">
                <CloseIcon />
              </button>
            </span>
          )}
          <span className="muted hint">
            {working ? `${visible.filter((r) => !r.pending?.includes("deleted")).length} of ${working.rules.length}` : ""}
          </span>
          <span className="spacer" />
          <label className="toggle">
            <input type="checkbox" checked={filter.showAutomatic} onChange={(e) => set("showAutomatic", e.target.checked)} />
            Show automatic
          </label>
          <label className="toggle">
            <input type="checkbox" checked={filter.showDisabled} onChange={(e) => set("showDisabled", e.target.checked)} />
            Show disabled
          </label>
          {filtered && (
            <button className="link" onClick={clearAll}>
              Clear filters
            </button>
          )}
          {matrixOff && (
            <button className="btn small" onClick={() => toggleSection("matrixOff")} title="Turn the zone matrix back on">
              Show matrix
            </button>
          )}
          <span className="menu-wrap">
            <button
              className="btn small"
              onClick={() => setExportMenu((v) => !v)}
              disabled={!working || exporting}
              aria-haspopup="menu"
              aria-expanded={exportMenu}
              title="Save the rules, or everything they depend on, to files"
            >
              {exporting ? "Exporting…" : "Export"} <ChevronIcon />
            </button>
            {exportMenu && (
              <>
                <span className="menu-backdrop" onClick={() => setExportMenu(false)} />
                <div className="menu" role="menu">
                  <button role="menuitem" onClick={exportEverything}>
                    <b>Everything (.zip)</b>
                    <span>Rules, automatic rules, aliases, zones, interfaces, NAT and the zone matrix, one CSV each</span>
                  </button>
                  <button role="menuitem" onClick={exportCsv}>
                    <b>Rules only (.csv)</b>
                    <span>The editable rules, in the format Import reads</span>
                  </button>
                </div>
              </>
            )}
          </span>
          <button className="btn small" onClick={() => setImporting(true)} disabled={!draft} title="Compare a CSV with these rules">
            Import
          </button>
          <button
            className="btn small"
            onClick={() => openEditor({ mode: "add" })}
            disabled={!ruleset}
            title="Add a rule with the full editor, with every field on one page"
          >
            <PlusIcon /> Add
          </button>
          <button
            className="btn primary small"
            onClick={() => {
              loadNetworks();
              setRuleWizard(true);
            }}
            disabled={!draft}
            title="Create a rule step by step"
          >
            <WandIcon /> New rule
          </button>
        </header>

        <div className="toolbar">
          <label className="search">
            <SearchIcon />
            <input
              type="search"
              placeholder="Search"
              value={filter.search}
              onChange={(e) => set("search", e.target.value)}
            />
          </label>
          <select aria-label="Interface or zone" value={filter.scope} onChange={(e) => set("scope", e.target.value)}>
            {SCOPE_GROUPS.map((g) => {
              if (g.type === "any") return <option key="__any" value="__any">All interfaces</option>;
              const items = ruleset?.interfaces.filter((i) => i.type === g.type) ?? [];
              if (!items.length) return null;
              return (
                <optgroup key={g.type} label={g.label}>
                  {items.map((i) => (
                    <option key={i.value} value={i.value}>
                      {i.label}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <div className="segmented" role="group" aria-label="Action">
            {ACTIONS.map((a) => {
              const on = filter.actions.includes(a);
              return (
                <button
                  key={a}
                  className={on ? `on action-${a}` : undefined}
                  aria-pressed={on}
                  onClick={() => set("actions", on ? filter.actions.filter((x) => x !== a) : [...filter.actions, a])}
                >
                  {a}
                </button>
              );
            })}
          </div>
          <select aria-label="IP version" value={filter.ipVersion} onChange={(e) => set("ipVersion", e.target.value)}>
            <option value="">IPv4 + IPv6</option>
            <option value="inet">IPv4</option>
            <option value="inet6">IPv6</option>
          </select>
          <select aria-label="Protocol" value={filter.protocol} onChange={(e) => set("protocol", e.target.value)}>
            <option value="">Any protocol</option>
            {protocols.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          {!!ruleset?.aliases.length && (
            <select aria-label="Alias" value={filter.alias} onChange={(e) => set("alias", e.target.value)}>
              <option value="">Any alias</option>
              {ruleset.aliases.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          )}
          {!!ruleset?.categories.length && (
            <select aria-label="Category" value={filter.category} onChange={(e) => set("category", e.target.value)}>
              <option value="">Any category</option>
              {ruleset.categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          )}
        </div>
        {error && <p className="error pad">{error}</p>}

        <div className="grid-wrap">
          <table className="grid">
            <thead>
              <tr>
                <th className="grip-col" aria-label="Reorder" />
                <th className="num">#</th>
                <th>Action</th>
                <th>Description</th>
                <th>Interface</th>
                <th>Dir</th>
                <th>IP</th>
                <th>Proto</th>
                <th>Source</th>
                <th>Destination</th>
                <th>Category</th>
                <th className="actions-col" aria-label="Actions" />
              </tr>
            </thead>
            <tbody ref={tbodyRef} className={dragKey ? "dragging" : undefined}>
              {visible.map((r) => (
                <RuleRow
                  key={r.key}
                  rule={r}
                  dragging={dragKey === r.key}
                  drop={drop?.key === r.key ? drop : null}
                  onGrab={(e) => startDrag(e, r.key)}
                  onEdit={() => openEditor({ mode: "edit", key: r.key })}
                  onDuplicate={() => openEditor({ mode: "duplicate", key: r.key })}
                  onToggle={() => draft && setDraft(toggleRule(draft, r.key, ctx))}
                  onDelete={() => draft && setDraft(deleteRule(draft, r.key))}
                />
              ))}
              {ruleset && !visible.length && (
                <tr>
                  <td colSpan={12} className="empty-row">
                    {filter.onlyKeys && filter.onlyKeys.keys.length === 0
                      ? "No rule matches this traffic, so OPNsense's default block applies."
                      : "No rules match these filters."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {pendingCount > 0 && (
          <div className="pending-bar">
            <span className="pending-dot" />
            <b>
              {pendingCount} unapplied change{pendingCount === 1 ? "" : "s"}
            </b>
            <span className="muted">The matrix above already shows the result.</span>
            <span className="spacer" />
            <button className="btn" onClick={() => ruleset && setDraft(emptyDraft(ruleset))}>
              Discard
            </button>
            <button className="btn primary" onClick={() => (setApplyError(null), setReviewing(true))}>
              Review and apply
            </button>
          </div>
        )}
      </section>

      {notice && <div className="toast">{notice}</div>}

      {editor && ruleset && (
        <RuleEditor
          title={editor.mode === "add" ? "Add rule" : editor.mode === "duplicate" ? "Duplicate rule" : "Edit rule"}
          initial={editorInitial()}
          interfaces={ruleset.interfaces}
          networks={networks}
          options={ruleOptions ?? NO_OPTIONS}
          firewallUrl={firewall.url}
          onCancel={() => setEditor(null)}
          onSave={saveEditor}
        />
      )}

      {ruleWizard && ruleset && (
        <RuleWizard
          ruleset={ruleset}
          networks={networks}
          options={ruleOptions ?? NO_OPTIONS}
          firewallUrl={firewall.url}
          initialOn={filter.scope.startsWith("__") ? "" : filter.scope}
          name={ifName}
          onCancel={() => setRuleWizard(false)}
          onFinish={stageWizardRule}
          onAdvanced={(fields) => {
            setRuleWizard(false);
            openEditor({ mode: "add", initial: fields });
          }}
        />
      )}

      {zoneWizard && ruleset && (
        <ZoneWizard
          ruleset={ruleset}
          busy={zoneBusy}
          error={zoneError}
          onCancel={() => {
            setZoneWizard(false);
            setZoneError(null);
          }}
          onFinish={finishZones}
        />
      )}
      {importing && draft && working && (
        <ImportWizard
          rules={draftRows(draft)}
          currentCsv={exportRulesCsv(working.rules)}
          interfaceName={(v) => ctx.interfaceLabels?.get(v) ?? v}
          onCancel={() => setImporting(false)}
          loadSection={(kind) => api.resourceSearch(firewall.id, kind)}
          onStage={importChanges}
        />
      )}
      {reviewing && draft && (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="review-title">
          <div className="dialog">
            <h2 id="review-title">Apply {pendingCount} change{pendingCount === 1 ? "" : "s"}?</h2>
            <ol className="change-list">
              {draft.changes.map((c, i) => (
                <li key={i}>{describeChange(c, ruleName)}</li>
              ))}
            </ol>
            {lockout.length > 0 && (
              <div className="warning">
                <b>Check you won't lock yourself out.</b> After this change,{" "}
                {lockout.map((z) => z.label).join(", ")} will no longer be fully allowed to reach the firewall. If
                this computer is connected through {lockout.length === 1 ? "that zone" : "one of those zones"}, the app
                and the web interface may stop working.
              </div>
            )}
            <p className="muted">
              The firewall saves a copy of its current configuration first, so you can undo this apply afterwards.
            </p>
            {applyError && <p className="error">{applyError}</p>}
            <div className="actions">
              <button className="btn" onClick={() => setReviewing(false)} disabled={applying}>
                Cancel
              </button>
              <button className={`btn ${lockout.length ? "danger" : "primary"}`} onClick={apply} disabled={applying}>
                {applying ? "Applying…" : lockout.length ? "Apply anyway" : "Apply"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface RowProps {
  rule: Rule;
  dragging: boolean;
  drop: DropTarget | null;
  onGrab: (e: React.PointerEvent) => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onToggle: () => void;
  onDelete: () => void;
}

function RuleRow({ rule, dragging, drop, onGrab, onEdit, onDuplicate, onToggle, onDelete }: RowProps) {
  const pending = rule.pending ?? [];
  const deleted = pending.includes("deleted");
  const editable = !rule.readOnly && !deleted;
  const cls = [
    !rule.enabled && "disabled",
    rule.readOnly && "automatic",
    deleted && "deleted",
    pending.length > 0 && !deleted && "changed",
    dragging && "dragging-row",
    drop && (drop.ok ? (drop.after ? "drop-after" : "drop-before") : "drop-invalid"),
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <tr
      className={cls}
      data-key={rule.key}
      title={rule.readOnly ? "Automatic rule, managed by OPNsense" : undefined}
      onDoubleClick={editable ? onEdit : undefined}
    >
      <td className="grip-col">
        {editable && (
          <span className="grip" onPointerDown={onGrab} title="Drag to reorder" aria-label="Drag to reorder">
            <GripIcon />
          </span>
        )}
      </td>
      <td className="num">{deleted ? "" : rule.position}</td>
      <td>
        <span className={`pill action-${rule.action}`}>{rule.action}</span>
      </td>
      <td className="descr">
        {rule.description || <span className="muted">No description</span>}
        {pending.includes("new") && <span className="tag pending-tag">new</span>}
        {pending.includes("edited") && <span className="tag pending-tag">edited</span>}
        {pending.includes("moved") && <span className="tag pending-tag">moved</span>}
        {pending.includes("toggled") && <span className="tag pending-tag">{rule.enabled ? "enabling" : "disabling"}</span>}
        {deleted && <span className="tag pending-tag">deleting</span>}
        {!rule.quick && <span className="tag" title="Not quick: later rules can override this one">late</span>}
        {!rule.enabled && !pending.includes("toggled") && <span className="tag">disabled</span>}
        {rule.readOnly && <span className="tag">automatic</span>}
        {rule.log && <span className="tag">log</span>}
        {rule.gateway && (
          <span className="tag route-tag" title={`Policy routing: matching traffic leaves through the ${rule.gateway} gateway`}>
            via {rule.gateway}
          </span>
        )}
        {rule.schedule && (
          <span className="tag sched-tag" title={`Only active during the ${rule.schedule} schedule`}>
            ⏱ {rule.schedule}
          </span>
        )}
      </td>
      <td className="ifs">
        {rule.interfaces.length ? (
          <>
            {rule.interfaceNot && <span className="not">not </span>}
            {rule.interfaceLabels.join(", ")}
          </>
        ) : (
          <span className="muted">Any</span>
        )}
      </td>
      <td>{DIRECTION_LABELS[rule.direction] ?? rule.direction}</td>
      <td>{IP_VERSION_LABELS[rule.ipVersion] ?? rule.ipVersion}</td>
      <td>{rule.protocol.toUpperCase()}</td>
      <td>
        <EndpointCell ep={rule.source} />
      </td>
      <td>
        <EndpointCell ep={rule.destination} />
      </td>
      <td>
        {rule.categories.map((c, i) => (
          <span key={c} className="category" style={{ borderLeftColor: rule.categoryColors[i] || undefined }}>
            {c}
          </span>
        ))}
      </td>
      <td className="actions-col">
        {editable && (
          <span className="row-actions">
            <label className="switch" title={rule.enabled ? "Disable rule" : "Enable rule"}>
              <input type="checkbox" checked={rule.enabled} onChange={onToggle} aria-label="Enabled" />
              <i />
            </label>
            <button className="icon-btn" onClick={onEdit} title="Edit" aria-label="Edit rule">
              <EditIcon />
            </button>
            <button className="icon-btn" onClick={onDuplicate} title="Duplicate" aria-label="Duplicate rule">
              <CopyIcon />
            </button>
            <button className="icon-btn danger-hover" onClick={onDelete} title="Delete" aria-label="Delete rule">
              <TrashIcon />
            </button>
          </span>
        )}
      </td>
    </tr>
  );
}

function EndpointCell({ ep }: { ep: Endpoint }) {
  return (
    <span className="endpoint">
      {ep.not && <span className="not">not </span>}
      {ep.labels.map((l, i) => (
        <span key={i} className={ep.aliases.includes(ep.values[i]) ? "alias" : undefined}>
          {i > 0 && ", "}
          {l}
        </span>
      ))}
      {ep.port && <span className="port">:{ep.port}</span>}
    </span>
  );
}
