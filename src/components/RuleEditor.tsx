import { useEffect, useMemo, useState } from "react";
import type { NetworkOptions } from "../api";
import type { InterfaceOption } from "../rules";
import { DEFAULT_FIELDS, type RuleFields } from "../staging";
import { CloseIcon } from "./Icons";

interface Props {
  title: string;
  initial: RuleFields;
  interfaces: InterfaceOption[];
  networks: NetworkOptions | null;
  onCancel: () => void;
  onSave: (fields: RuleFields) => void;
}

const PROTOCOLS = ["any", "TCP", "UDP", "TCP/UDP", "ICMP", "IPV6-ICMP", "ESP", "AH", "GRE", "IGMP", "OSPF"];
const ACTIONS = ["pass", "block", "reject"] as const;
const PORT_PROTOCOLS = new Set(["TCP", "UDP", "TCP/UDP"]);

export function RuleEditor({ title, initial, interfaces, networks, onCancel, onSave }: Props) {
  const [f, setF] = useState<RuleFields>({ ...DEFAULT_FIELDS, ...initial });
  const set = (k: string, v: string) => setF((cur) => ({ ...cur, [k]: v }));
  const selectedIfs = useMemo(() => new Set(f.interface.split(",").filter(Boolean)), [f.interface]);
  const usesPorts = PORT_PROTOCOLS.has(f.protocol.toUpperCase());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const toggleIf = (v: string) => {
    const next = new Set(selectedIfs);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    set("interface", [...next].join(","));
  };

  const addressChoices = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    for (const section of ["networks", "aliases"]) {
      for (const [value, label] of Object.entries(networks?.[section]?.items ?? {})) {
        out.push({ value, label: section === "aliases" ? `${label} (alias)` : label });
      }
    }
    return out;
  }, [networks]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({ ...f, source_port: usesPorts ? f.source_port : "", destination_port: usesPorts ? f.destination_port : "" });
  };

  const choosable = interfaces.filter((i) => i.type === "interface" || i.type === "group");
  const floating = selectedIfs.size !== 1;

  return (
    <aside className="drawer" role="dialog" aria-modal="true" aria-label={title}>
      <form onSubmit={submit} className="drawer-form">
        <header className="drawer-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Close">
            <CloseIcon />
          </button>
        </header>

        <div className="drawer-body">
          <label className="field">
            <span>Description</span>
            <input value={f.description} onChange={(e) => set("description", e.target.value)} placeholder="What this rule is for" autoFocus />
          </label>

          <div className="field">
            <span>Action</span>
            <div className="segmented wide" role="radiogroup" aria-label="Action">
              {ACTIONS.map((a) => (
                <button
                  type="button"
                  key={a}
                  role="radio"
                  aria-checked={f.action === a}
                  className={f.action === a ? `on action-${a}` : undefined}
                  onClick={() => set("action", a)}
                >
                  {a}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <span>Interfaces</span>
            <div className="if-list">
              {choosable.map((i) => (
                <label key={i.value} className={`if-chip${selectedIfs.has(i.value) ? " on" : ""}`}>
                  <input type="checkbox" checked={selectedIfs.has(i.value)} onChange={() => toggleIf(i.value)} />
                  {i.label}
                  {i.type === "group" && <small>group</small>}
                </label>
              ))}
            </div>
            <p className="hint">
              {floating
                ? "No interface or several interfaces makes this a floating rule, which is checked before all others."
                : "Applies to traffic on this interface."}
            </p>
          </div>

          <div className="row">
            <label className="field">
              <span>Direction</span>
              <select value={f.direction} onChange={(e) => set("direction", e.target.value)}>
                <option value="in">In</option>
                <option value="out">Out</option>
                <option value="any">Both</option>
              </select>
            </label>
            <label className="field">
              <span>IP version</span>
              <select value={f.ipprotocol} onChange={(e) => set("ipprotocol", e.target.value)}>
                <option value="inet">IPv4</option>
                <option value="inet6">IPv6</option>
                <option value="inet46">IPv4 + IPv6</option>
              </select>
            </label>
            <label className="field">
              <span>Protocol</span>
              <select value={f.protocol} onChange={(e) => set("protocol", e.target.value)}>
                {[...new Set([...PROTOCOLS, f.protocol])].map((p) => (
                  <option key={p} value={p}>
                    {p === "any" ? "Any" : p}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {(["source", "destination"] as const).map((side) => (
            <fieldset key={side} className="endpoint-fields">
              <legend>{side === "source" ? "Source" : "Destination"}</legend>
              <div className="row">
                <label className="field grow">
                  <span>Address</span>
                  <input
                    list="address-choices"
                    value={f[`${side}_net`]}
                    onChange={(e) => set(`${side}_net`, e.target.value)}
                    placeholder="any, a network, an alias, or 10.0.0.0/24"
                    spellCheck={false}
                  />
                </label>
                {usesPorts && (
                  <label className="field port">
                    <span>Port</span>
                    <input
                      value={f[`${side}_port`]}
                      onChange={(e) => set(`${side}_port`, e.target.value)}
                      placeholder="any"
                      spellCheck={false}
                    />
                  </label>
                )}
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={f[`${side}_not`] === "1"}
                  onChange={(e) => set(`${side}_not`, e.target.checked ? "1" : "0")}
                />
                Match everything except this address
              </label>
            </fieldset>
          ))}
          <datalist id="address-choices">
            {addressChoices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </datalist>

          <div className="checks">
            <label className="check">
              <input type="checkbox" checked={f.enabled === "1"} onChange={(e) => set("enabled", e.target.checked ? "1" : "0")} />
              Enabled
            </label>
            <label className="check">
              <input type="checkbox" checked={f.log === "1"} onChange={(e) => set("log", e.target.checked ? "1" : "0")} />
              Log matching traffic
            </label>
            <label className="check" title="When off, a later matching rule can override this one">
              <input type="checkbox" checked={f.quick === "1"} onChange={(e) => set("quick", e.target.checked ? "1" : "0")} />
              Stop at first match (quick)
            </label>
          </div>
        </div>

        <footer className="drawer-foot">
          <span className="hint">Changes are staged until you click Apply.</span>
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            Save
          </button>
        </footer>
      </form>
    </aside>
  );
}
