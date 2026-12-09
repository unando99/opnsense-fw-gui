import { useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "../api";
import { planImport, type FieldDiff, type ImportPlan } from "../csvRules";
import { planSection, readExportZip, type SectionPlan } from "../bundleImport";
import { RESOURCES, type ResourceKind, type Row } from "../resources";
import type { Rule } from "../rules";
import { useDraggable } from "./useDraggable";
import { CloseIcon } from "./Icons";

interface Props {
  rules: Rule[];
  /** Current rules as CSV, for the "copy for an LLM" shortcut. */
  currentCsv: string;
  /** Turns an IPv4 interface id like `opt1` into its name. */
  interfaceName: (v: string) => string;
  /** Current items of an alias/zone/NAT list, for comparing an export ZIP. */
  loadSection: (kind: ResourceKind) => Promise<Row[]>;
  onCancel: () => void;
  /** Saves alias/zone/NAT changes and stages rule changes. Rejects to show an error. */
  onStage: (plan: ImportPlan | null, sections: SectionPlan[], selected: Set<string>) => Promise<void>;
}

/** One change in the review list, from the rules or from another section. */
interface ReviewItem {
  id: string;
  kind: "add" | "update" | "delete" | "order";
  title: string;
  diffs: FieldDiff[];
  warnings: string[];
  defaultOn: boolean;
}

interface ReviewGroup {
  key: string;
  title: string;
  rowCount: number;
  errors: string[];
  items: ReviewItem[];
  show: (field: string, v: string) => string;
}

const FIELD_LABELS: Record<string, string> = {
  interfacenot: "invert interface",
  ipprotocol: "IP version",
  source_net: "source",
  source_not: "invert source",
  source_port: "source port",
  destination_net: "destination",
  destination_not: "invert destination",
  destination_port: "destination port",
};

const KIND_LABEL: Record<ReviewItem["kind"], string> = { add: "New", update: "Changed", delete: "Not in file", order: "Order" };

export function ImportWizard({ rules, currentCsv, interfaceName, loadSection, onCancel, onStage }: Props) {
  const drag = useDraggable();
  const [step, setStep] = useState<"source" | "review">("source");
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [sectionTexts, setSectionTexts] = useState<Partial<Record<ResourceKind, string>>>({});
  const [sections, setSections] = useState<SectionPlan[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  /** Set when saving ran but some changes failed: what worked is saved, so only Close is offered. */
  const [finished, setFinished] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const pickFile = async () => {
    try {
      const f = await api.openTextFile();
      if (!f) return;
      if (f.bytes) {
        const bundle = await readExportZip(new Uint8Array(f.bytes));
        setText(bundle.rules ?? "");
        setSectionTexts(bundle.sections);
        const parts = [bundle.rules !== undefined ? "rules" : "", ...Object.keys(bundle.sections).map((k) => RESOURCES[k as ResourceKind].title.toLowerCase())];
        setFileName(`${f.name} (${parts.filter(Boolean).join(", ")})`);
      } else {
        setText(f.contents);
        setSectionTexts({});
        setFileName(f.name);
      }
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const copyCurrent = async () => {
    try {
      await navigator.clipboard.writeText(currentCsv);
      setCopied(true);
    } catch {
      setError("Couldn't copy to the clipboard. Use Export instead.");
    }
  };

  const compare = async () => {
    setError(null);
    setBusy("Reading the firewall's current settings…");
    try {
      const p = text.trim() ? planImport(text, rules) : null;
      const kinds = Object.keys(sectionTexts) as ResourceKind[];
      const plans: SectionPlan[] = [];
      for (const k of kinds) {
        try {
          plans.push(planSection(k, sectionTexts[k]!, await loadSection(k)));
        } catch (e) {
          const what = RESOURCES[k].title.toLowerCase();
          plans.push({ section: k, file: what, items: [], errors: [`Couldn't read the current ${what}: ${errorMessage(e)}`], order: [], rowCount: 0 });
        }
      }
      setPlan(p);
      setSections(plans);
      const all = [...(p?.items ?? []), ...plans.flatMap((x) => x.items)];
      setSelected(new Set(all.filter((i) => i.defaultOn).map((i) => i.id)));
      setStep("review");
    } finally {
      setBusy(null);
    }
  };

  const stage = async () => {
    setError(null);
    setBusy("Saving…");
    try {
      await onStage(plan, sections, selected);
    } catch (e) {
      setError(errorMessage(e));
      setFinished(true);
    } finally {
      setBusy(null);
    }
  };

  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const showRule = (field: string, v: string) => {
    if (field === "interface") return v ? v.split(",").map(interfaceName).join(", ") : "any (floating)";
    if (v === "") return "(blank)";
    return v;
  };
  const showResource = (field: string, v: string) => {
    if (field === "interface" || field === "members") return v ? v.split(",").map(interfaceName).join(", ") : "(none)";
    if (v === "") return "(blank)";
    return v;
  };

  const groups: ReviewGroup[] = useMemo(() => {
    const out: ReviewGroup[] = [];
    if (plan) out.push({ key: "rules", title: "Rules", rowCount: plan.rowCount, errors: plan.errors, items: plan.items, show: showRule });
    for (const sp of sections) {
      const title = RESOURCES[sp.section].title;
      const nat = sp.section !== "alias" && sp.section !== "group";
      out.push({ key: sp.section, title: nat ? `NAT: ${title}` : title, rowCount: sp.rowCount, errors: sp.errors, items: sp.items, show: showResource });
    }
    return out;
  }, [plan, sections]);
  const allItems = groups.flatMap((g) => g.items);
  const sectionSelected = sections.reduce((n, sp) => n + sp.items.filter((i) => selected.has(i.id)).length, 0);
  const ruleSelected = selected.size - sectionSelected;
  const hasSections = Object.keys(sectionTexts).length > 0;

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Import from CSV or export ZIP">
      <div className="dialog wizard" style={drag.style}>
        <header className="wizard-head drag-handle" {...drag.handleProps}>
          <div>
            <h3>Import</h3>
            <ol className="steps">
              <li className={step === "source" ? "on" : "done"}>Choose file</li>
              <li className={step === "review" ? "on" : undefined}>Confirm each change</li>
              <li>Review and apply</li>
            </ol>
          </div>
          <button className="icon-btn" onClick={onCancel} aria-label="Close">
            <CloseIcon />
          </button>
        </header>

        {step === "source" && (
          <div className="wizard-body">
            <p>
              Load the <b>Export › Everything</b> ZIP to compare rules, aliases, zones and NAT, or a rules CSV. Rows are matched by their <code>uuid</code> (aliases and zones also by
              name); a row with a blank uuid becomes a new item. You confirm every change before anything is saved.
            </p>
            <div className="wizard-actions-row">
              <button className="btn" onClick={pickFile}>
                Choose CSV or ZIP…
              </button>
              <button className="btn" onClick={copyCurrent}>
                {copied ? "Copied current rules" : "Copy current rules as CSV"}
              </button>
              {fileName && <span className="muted">{fileName}</span>}
            </div>
            <label className="field">
              <span>Or paste CSV (for example, an LLM's corrected version)</span>
              <textarea
                rows={10}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  setFileName(null);
                }}
                placeholder="uuid,enabled,action,quick,interface,…"
                spellCheck={false}
              />
            </label>
            <details className="help">
              <summary>Tips for asking an LLM to check your rules</summary>
              <ul>
                <li>Paste the exported CSV and ask it to return the full CSV with the same columns, fixed.</li>
                <li>Ask it to keep every uuid unchanged, and to leave uuid blank for rules it adds.</li>
                <li>The *_names columns are for reading only. Changes there are ignored; edit the value columns instead.</li>
                <li>Rules higher in the file are checked first, within their section.</li>
              </ul>
            </details>
            {error && <p className="error">{error}</p>}
          </div>
        )}

        {step === "review" && (
          <div className="wizard-body">
            {allItems.length === 0 && !groups.some((g) => g.errors.length) ? (
              <p className="muted">The file matches what's on the firewall. There's nothing to change.</p>
            ) : (
              <div className="select-row">
                <button className="link" onClick={() => setSelected(new Set(allItems.map((i) => i.id)))}>
                  Select all
                </button>
                <button className="link" onClick={() => setSelected(new Set())}>
                  Select none
                </button>
                <span className="muted">{selected.size} selected</span>
              </div>
            )}
            {groups.map((g) => {
              const c = { add: 0, update: 0, delete: 0, order: 0 };
              for (const i of g.items) c[i.kind]++;
              return (
                <section key={g.key} className="import-group">
                  <h4>
                    {g.title}{" "}
                    <span className="muted">
                      {g.rowCount} {g.rowCount === 1 ? "row" : "rows"}: {c.update} changed, {c.add} new
                      {c.delete ? `, ${c.delete} not in the file` : ""}
                      {c.order ? ", order differs" : ""}
                    </span>
                  </h4>
                  {g.errors.length > 0 && (
                    <div className="warning">
                      <b>Some rows were skipped:</b>
                      <ul>
                        {g.errors.map((e, i) => (
                          <li key={i}>{e}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {g.items.length === 0 && !g.errors.length && <p className="muted">No differences.</p>}
                  <ul className="change-items">
                    {g.items.map((item) => (
                      <li key={item.id} className={`change-item${selected.has(item.id) ? " on" : ""}`}>
                        <label className="change-title">
                          <input type="checkbox" checked={selected.has(item.id)} onChange={() => toggle(item.id)} />
                          <span className={`kind kind-${item.kind}`}>{KIND_LABEL[item.kind]}</span>
                          {item.title}
                        </label>
                        {item.diffs.length > 0 && (
                          <table className="diff">
                            <tbody>
                              {item.diffs.map((d) => (
                                <tr key={d.field}>
                                  <th>{FIELD_LABELS[d.field] ?? d.field}</th>
                                  {item.kind === "update" && <td className="from">{g.show(d.field, d.from)}</td>}
                                  {item.kind === "update" && <td className="arrow">→</td>}
                                  <td className="to">{g.show(d.field, d.to)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        {item.warnings.map((w, i) => (
                          <p key={i} className="hint">
                            {w}
                          </p>
                        ))}
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
            {sectionSelected > 0 && (
              <p className="hint">
                Alias, zone and NAT changes are saved and applied on the firewall when you continue, after a configuration
                backup you can restore with Undo. Rule changes are staged as usual for you to review and apply.
              </p>
            )}
            {error && <p className="error">{error}</p>}
          </div>
        )}

        <footer className="wizard-foot">
          {step === "review" && !finished && (
            <button className="btn" onClick={() => setStep("source")}>
              Back
            </button>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>
            {finished ? "Close" : "Cancel"}
          </button>
          {finished ? null : step === "source" ? (
            <button className="btn primary" onClick={compare} disabled={(!text.trim() && !hasSections) || !!busy}>
              {busy ?? "Compare with the firewall"}
            </button>
          ) : (
            <button className="btn primary" disabled={!selected.size || !!busy} onClick={stage}>
              {busy ??
                (sectionSelected
                  ? `Apply ${sectionSelected} and stage ${ruleSelected} rule ${ruleSelected === 1 ? "change" : "changes"}`
                  : `Stage ${selected.size} ${selected.size === 1 ? "change" : "changes"}`)}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
