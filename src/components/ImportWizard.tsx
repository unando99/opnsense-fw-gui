import { useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "../api";
import { planImport, type ImportItem, type ImportPlan } from "../csvRules";
import { rulesCsvFromZip } from "../exportBundle";
import type { Rule } from "../rules";
import { useDraggable } from "./useDraggable";
import { CloseIcon } from "./Icons";

interface Props {
  rules: Rule[];
  /** Current rules as CSV, for the "copy for an LLM" shortcut. */
  currentCsv: string;
  /** Turns an IPv4 interface id like `opt1` into its name. */
  interfaceName: (v: string) => string;
  onCancel: () => void;
  onStage: (plan: ImportPlan, selected: Set<string>) => void;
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

const KIND_LABEL: Record<ImportItem["kind"], string> = { add: "New", update: "Changed", delete: "Not in file", order: "Order" };

export function ImportWizard({ rules, currentCsv, interfaceName, onCancel, onStage }: Props) {
  const drag = useDraggable();
  const [step, setStep] = useState<"source" | "review">("source");
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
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
      setText(f.bytes ? await rulesCsvFromZip(new Uint8Array(f.bytes)) : f.contents);
      setFileName(f.bytes ? `${f.name} › rules.csv` : f.name);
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

  const compare = () => {
    const p = planImport(text, rules);
    setPlan(p);
    setSelected(new Set(p.items.filter((i) => i.defaultOn).map((i) => i.id)));
    setStep("review");
  };

  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const counts = useMemo(() => {
    const c = { add: 0, update: 0, delete: 0, order: 0 };
    for (const i of plan?.items ?? []) c[i.kind]++;
    return c;
  }, [plan]);

  const show = (field: string, v: string) => {
    if (field === "interface") return v ? v.split(",").map(interfaceName).join(", ") : "any (floating)";
    if (v === "") return "(blank)";
    return v;
  };

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Import rules from CSV">
      <div className="dialog wizard" style={drag.style}>
        <header className="wizard-head drag-handle" {...drag.handleProps}>
          <div>
            <h3>Import rules from CSV</h3>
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
              Load a rules CSV in the same format as <b>Export</b>, or the export ZIP itself (its rules.csv is used). Rows are matched to your rules by their <code>uuid</code>; a
              row with a blank uuid becomes a new rule. Nothing changes on the firewall until you apply.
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

        {step === "review" && plan && (
          <div className="wizard-body">
            <p className="summary-line">
              {plan.rowCount} rows read. {counts.update} changed, {counts.add} new
              {counts.delete ? `, ${counts.delete} of your rules aren't in the file` : ""}
              {counts.order ? ", order differs" : ""}.
            </p>
            {plan.errors.length > 0 && (
              <div className="warning">
                <b>Some rows were skipped:</b>
                <ul>
                  {plan.errors.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
            {plan.items.length === 0 ? (
              <p className="muted">The file matches your current rules. There's nothing to change.</p>
            ) : (
              <>
                <div className="select-row">
                  <button className="link" onClick={() => setSelected(new Set(plan.items.map((i) => i.id)))}>
                    Select all
                  </button>
                  <button className="link" onClick={() => setSelected(new Set())}>
                    Select none
                  </button>
                  <span className="muted">{selected.size} selected</span>
                </div>
                <ul className="change-items">
                  {plan.items.map((item) => (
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
                                {item.kind === "update" && <td className="from">{show(d.field, d.from)}</td>}
                                {item.kind === "update" && <td className="arrow">→</td>}
                                <td className="to">{show(d.field, d.to)}</td>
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
              </>
            )}
          </div>
        )}

        <footer className="wizard-foot">
          {step === "review" && (
            <button className="btn" onClick={() => setStep("source")}>
              Back
            </button>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          {step === "source" ? (
            <button className="btn primary" onClick={compare} disabled={!text.trim()}>
              Compare with current rules
            </button>
          ) : (
            <button className="btn primary" disabled={!selected.size} onClick={() => plan && onStage(plan, selected)}>
              Stage {selected.size} {selected.size === 1 ? "change" : "changes"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
