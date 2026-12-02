import { useEffect, useMemo, useState } from "react";
import type { Ruleset } from "../rules";
import {
  sharedRules,
  suggestZones,
  zoneCandidates,
  zoneNameProblem,
  type SharedRule,
  type ZonePlan,
} from "../zoneSetup";
import { useDraggable } from "./useDraggable";
import { CloseIcon, PlusIcon, TrashIcon } from "./Icons";

export interface ZoneSetupResult {
  zones: ZonePlan[];
  /** Shared rules to turn into zone rules, per zone id. */
  rules: { zone: string; rule: SharedRule }[];
}

interface Props {
  ruleset: Ruleset;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onFinish: (result: ZoneSetupResult) => void;
}

type Step = "zones" | "rules" | "confirm";

export function ZoneWizard({ ruleset, busy, error, onCancel, onFinish }: Props) {
  const drag = useDraggable();
  const candidates = useMemo(() => zoneCandidates(ruleset), [ruleset]);
  const existing = useMemo(
    () => [...ruleset.groups.map((g) => g.name), ...ruleset.interfaces.map((i) => i.label), ...ruleset.interfaces.map((i) => i.value)],
    [ruleset],
  );
  const [step, setStep] = useState<Step>("zones");
  const [zones, setZones] = useState<ZonePlan[]>(() => suggestZones(ruleset, existing));
  const [picked, setPicked] = useState<Record<string, number>>({});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !busy && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, busy]);

  const zoneOf = (iface: string) => zones.find((z) => z.members.includes(iface))?.id ?? "";
  const assign = (iface: string, zoneId: string) =>
    setZones((cur) =>
      cur.map((z) => ({
        ...z,
        members: z.id === zoneId ? [...z.members.filter((m) => m !== iface), iface] : z.members.filter((m) => m !== iface),
      })),
    );
  const addZone = () =>
    setZones((cur) => [...cur, { id: `z${Date.now()}`, name: `Zone_${String.fromCharCode(97 + cur.length)}`, members: [] }]);

  const problems = zones.map((z, i) =>
    zoneNameProblem(z.name, [...existing, ...zones.filter((_, j) => j !== i).map((o) => o.name)]),
  );
  const usable = zones.filter((z) => z.members.length > 0);
  const zonesOk = usable.length > 0 && zones.every((z, i) => !z.members.length || !problems[i]);

  // Shared rules per zone; the user picks how many from the top to convert.
  const shared = useMemo(
    () => Object.fromEntries(usable.map((z) => [z.id, sharedRules(ruleset, z)])) as Record<string, SharedRule[]>,
    [usable, ruleset],
  );
  const defaultPick = (list: SharedRule[]) => {
    const firstLoose = list.findIndex((r) => r.looser);
    return firstLoose === -1 ? list.length : firstLoose;
  };
  const pickCount = (zoneId: string) => picked[zoneId] ?? defaultPick(shared[zoneId] ?? []);

  const ifName = (v: string) => ruleset.interfaces.find((i) => i.value === v)?.label ?? v;
  const result: ZoneSetupResult = {
    zones: usable,
    rules: usable.flatMap((z) => (shared[z.id] ?? []).slice(0, pickCount(z.id)).map((rule) => ({ zone: z.id, rule }))),
  };
  const removed = result.rules.reduce((n, r) => n + r.rule.replaces.length, 0);

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="Set up zones">
      <div className="dialog wizard" style={drag.style}>
        <header className="wizard-head drag-handle" {...drag.handleProps}>
          <div>
            <h3>Set up zones</h3>
            <ol className="steps">
              <li className={step === "zones" ? "on" : "done"}>Group interfaces</li>
              <li className={step === "rules" ? "on" : step === "confirm" ? "done" : undefined}>Share rules</li>
              <li className={step === "confirm" ? "on" : undefined}>Create</li>
            </ol>
          </div>
          <button className="icon-btn" onClick={onCancel} disabled={busy} aria-label="Close">
            <CloseIcon />
          </button>
        </header>

        {step === "zones" && (
          <div className="wizard-body">
            <p>
              A zone is an OPNsense interface group. Interfaces in the same zone share its rules, so a rule like “IoT can’t reach
              private networks” is written once instead of once per VLAN. Suggestions are based on interfaces that already have
              the same rules, or similar names. Interfaces you leave out keep working as they do now.
            </p>
            <div className="zone-setup">
              <table className="grid compact">
                <thead>
                  <tr>
                    <th>Interface</th>
                    <th className="num">Rules</th>
                    <th>Zone</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((c) => (
                    <tr key={c.value}>
                      <td>
                        {c.label}
                        {c.label.toLowerCase() !== c.value && <span className="muted"> {c.value}</span>}
                        {c.internet && <span className="tag">internet</span>}
                      </td>
                      <td className="num">{c.ruleCount}</td>
                      <td>
                        <select value={zoneOf(c.value)} onChange={(e) => assign(c.value, e.target.value)} aria-label={`Zone for ${c.label}`}>
                          <option value="">No zone</option>
                          {zones.map((z) => (
                            <option key={z.id} value={z.id}>
                              {z.name || "(unnamed)"}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="zone-list">
                <div className="zone-list-head">
                  <b>New zones</b>
                  <button className="btn small" onClick={addZone}>
                    <PlusIcon /> Add zone
                  </button>
                </div>
                {zones.length === 0 && <p className="muted">No suggestions. Add a zone, then pick it for each interface.</p>}
                {zones.map((z, i) => (
                  <div key={z.id} className="zone-entry">
                    <div className="zone-entry-row">
                      <input
                        value={z.name}
                        aria-label="Zone name"
                        onChange={(e) => setZones((cur) => cur.map((o) => (o.id === z.id ? { ...o, name: e.target.value } : o)))}
                      />
                      <button
                        className="icon-btn danger-hover"
                        title="Remove zone"
                        aria-label="Remove zone"
                        onClick={() => setZones((cur) => cur.filter((o) => o.id !== z.id))}
                      >
                        <TrashIcon />
                      </button>
                    </div>
                    <span className="hint">{z.members.length ? z.members.map(ifName).join(", ") : "No interfaces yet"}</span>
                    {z.members.length > 0 && problems[i] && <span className="error">{problems[i]}</span>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === "rules" && (
          <div className="wizard-body">
            <p>
              Rules that every interface in a zone has, in the same order from the top, can become one zone rule. OPNsense checks
              zone rules before interface rules, so only that shared top part can move without changing what is allowed. Pick how
              far down to go; everything else stays on the interfaces.
            </p>
            {usable.map((z) => {
              const list = shared[z.id] ?? [];
              const count = pickCount(z.id);
              return (
                <section key={z.id} className="zone-rules">
                  <h4>
                    {z.name} <span className="muted">· {z.members.map(ifName).join(", ")}</span>
                  </h4>
                  {z.members.length < 2 ? (
                    <p className="muted">One interface: its rules stay where they are.</p>
                  ) : list.length === 0 ? (
                    <p className="muted">These interfaces' rules differ from the first rule on, so they stay on the interfaces.</p>
                  ) : (
                    <ul className="change-items">
                      {list.map((r, i) => (
                        <li key={i} className={`change-item${i < count ? " on" : ""}`}>
                          <label className="change-title">
                            <input
                              type="checkbox"
                              checked={i < count}
                              onChange={() => setPicked((cur) => ({ ...cur, [z.id]: i < count ? i : i + 1 }))}
                            />
                            <span className={`kind kind-${r.fields.action === "pass" ? "add" : "delete"}`}>{r.fields.action}</span>
                            {r.description || `Rule ${i + 1}`}
                          </label>
                          <p className="hint">
                            {r.fields.protocol !== "any" ? `${r.fields.protocol.toUpperCase()} ` : ""}from {r.fields.source_net || "any"} to{" "}
                            {r.fields.destination_net || "any"}
                            {r.fields.destination_port ? ` port ${r.fields.destination_port}` : ""}. Replaces {r.replaces.length}{" "}
                            interface rules.
                          </p>
                          {r.looser && <p className="hint warn-text">Broader than before: {r.looser}.</p>}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}

        {step === "confirm" && (
          <div className="wizard-body">
            <p className="summary-line">This will:</p>
            <ol className="confirm-list">
              <li>
                Create {result.zones.length} zone{result.zones.length === 1 ? "" : "s"} on the firewall now:{" "}
                {result.zones.map((z) => `${z.name} (${z.members.map(ifName).join(", ")})`).join("; ")}. Creating a zone doesn't
                change what traffic is allowed.
              </li>
              <li>
                {result.rules.length
                  ? `Stage ${result.rules.length} zone rule${result.rules.length === 1 ? "" : "s"} replacing ${removed} interface rules.`
                  : "Leave all rules where they are."}{" "}
                Staged rules appear in the rules list, and nothing changes until you review and apply them.
              </li>
            </ol>
            {error && <p className="error">{error}</p>}
          </div>
        )}

        <footer className="wizard-foot">
          {step !== "zones" && (
            <button className="btn" disabled={busy} onClick={() => setStep(step === "confirm" ? "rules" : "zones")}>
              Back
            </button>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          {step === "zones" && (
            <button className="btn primary" disabled={!zonesOk} onClick={() => setStep("rules")}>
              Next
            </button>
          )}
          {step === "rules" && (
            <button className="btn primary" onClick={() => setStep("confirm")}>
              Next
            </button>
          )}
          {step === "confirm" && (
            <button className="btn primary" disabled={busy} onClick={() => onFinish(result)}>
              {busy ? "Creating zones…" : "Create zones"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
