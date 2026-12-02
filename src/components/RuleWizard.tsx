import { useEffect, useMemo, useRef, useState } from "react";
import type { NetworkOptions } from "../api";
import type { Ruleset } from "../rules";
import {
  buildRule,
  defaultChoices,
  groupedAddresses,
  groupedInterfaces,
  privateAliases,
  suggestDescription,
  summary,
  TRAFFIC,
  PORT_PROTOCOLS,
  type Endpoint,
  type WizardChoices,
} from "../ruleWizard";
import type { RuleFields } from "../staging";
import { openUrl } from "@tauri-apps/plugin-opener";
import { NO_OPTIONS, type RuleOptions } from "../ruleOptions";
import { useDraggable } from "./useDraggable";
import { CloseIcon } from "./Icons";

interface Props {
  ruleset: Ruleset;
  networks: NetworkOptions | null;
  options?: RuleOptions;
  firewallUrl?: string;
  /** Interface the rules list is filtered to, used as the starting point. */
  initialOn: string;
  name: (v: string) => string;
  onCancel: () => void;
  onFinish: (fields: RuleFields, position: "top" | "bottom") => void;
  /** Continue in the full editor with what has been chosen so far. */
  onAdvanced: (fields: RuleFields) => void;
}

const STEPS = ["Action", "From", "To", "Traffic", "Finish"] as const;
type Step = (typeof STEPS)[number];

const ACTIONS = [
  {
    id: "pass",
    label: "Allow",
    sub: "Let the traffic through",
    tip: "Pass: matching traffic is allowed, and replies to it are allowed back automatically.",
  },
  {
    id: "block",
    label: "Block",
    sub: "Drop it silently",
    tip: "Block: matching traffic is dropped without telling the sender. Good for the internet side, where you don't want to reveal anything.",
  },
  {
    id: "reject",
    label: "Reject",
    sub: "Refuse it with a reply",
    tip: "Reject: matching traffic is refused and the sender is told right away, so apps fail fast instead of waiting. Good between your own networks.",
  },
] as const;

const IP_VERSIONS = [
  { id: "inet", label: "IPv4", tip: "Only IPv4 traffic. Most home and office networks use IPv4 for local traffic." },
  { id: "inet6", label: "IPv6", tip: "Only IPv6 traffic." },
  { id: "inet46", label: "Both", tip: "IPv4 and IPv6. Use this when your networks are dual stack." },
] as const;

const PROTOCOLS = ["TCP", "UDP", "TCP/UDP", "ICMP", "ESP", "GRE"];

/** Hover or focus anything with data-tip to see it, in a box that isn't clipped by scrolling areas. */
function useTooltip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null);
  const show = (e: React.SyntheticEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-tip]");
    if (!el) return setTip(null);
    const r = el.getBoundingClientRect();
    const below = r.top < 90;
    setTip({ text: el.dataset.tip ?? "", x: Math.min(Math.max(r.left + r.width / 2, 150), window.innerWidth - 150), y: below ? r.bottom + 8 : r.top - 8, below });
  };
  const node = tip ? (
    <div className={`tooltip${tip.below ? " below" : ""}`} role="tooltip" style={{ left: tip.x, top: tip.y }}>
      {tip.text}
    </div>
  ) : null;
  return { show, hide: () => setTip(null), node };
}

const Tip = ({ text }: { text: string }) => (
  <span className="tip-icon" data-tip={text} tabIndex={0} aria-label={text}>
    i
  </span>
);

function Choice(props: { on: boolean; label: string; sub?: string; tip: string; disabled?: boolean; onClick: () => void; tone?: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.on}
      className={`choice${props.on ? " on" : ""}${props.tone ? ` tone-${props.tone}` : ""}`}
      data-tip={props.tip}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <b>{props.label}</b>
      {props.sub && <span>{props.sub}</span>}
    </button>
  );
}

export function RuleWizard({ ruleset, networks, options = NO_OPTIONS, firewallUrl, initialOn, name, onCancel, onFinish, onAdvanced }: Props) {
  const drag = useDraggable();
  const zones = useMemo(
    () =>
      ruleset.interfaces
        .filter((i) => i.type === "interface" || i.type === "group")
        .sort((a, b) => (a.type === b.type ? 0 : a.type === "group" ? -1 : 1)),
    [ruleset],
  );
  const firstZone = zones.find((z) => z.value === initialOn)?.value ?? "";
  const [c, setC] = useState<WizardChoices>(() => defaultChoices(firstZone));
  const [step, setStep] = useState<Step>("Action");
  const [onTouched, setOnTouched] = useState(false);
  const tooltip = useTooltip();
  const bodyRef = useRef<HTMLDivElement>(null);

  const privates = useMemo(() => privateAliases(ruleset), [ruleset]);
  const [internetAlias, setInternetAlias] = useState<string>(privates[0] ?? "");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  useEffect(() => {
    bodyRef.current?.scrollTo(0, 0);
    tooltip.hide();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const set = <K extends keyof WizardChoices>(k: K, v: WizardChoices[K]) => setC((cur) => ({ ...cur, [k]: v }));
  const setFrom = (from: Endpoint) =>
    setC((cur) => ({ ...cur, from, on: !onTouched && from.kind === "zone" ? from.value : cur.on }));

  const ifGroups = useMemo(() => groupedInterfaces(ruleset), [ruleset]);
  const addrGroups = useMemo(() => groupedAddresses(ruleset, networks), [ruleset, networks]);
  const knownAddr = useMemo(() => new Set(addrGroups.flatMap((g) => g.options.map((o) => o.value))), [addrGroups]);
  // Sides where the person chose to type an address instead of picking one.
  const [typed, setTyped] = useState<Record<string, boolean>>({});

  const built = buildRule(ruleset, c, internetAlias || null, name);
  const idx = STEPS.indexOf(step);

  const stepProblem = (): string | null => {
    if (step === "From") {
      if (c.from.kind === "zone" && !c.from.value) return "Pick a zone or network.";
      if (c.from.kind === "address" && !c.from.value.trim()) return "Enter an address, network or alias.";
      if (c.from.kind === "internet" && !internetAlias) return "The internet option needs an alias of your private ranges.";
    }
    if (step === "To") {
      if (c.to.kind === "zone" && !c.to.value) return "Pick a zone or network.";
      if (c.to.kind === "address" && !c.to.value.trim()) return "Enter an address, network or alias.";
      if (c.to.kind === "internet" && !internetAlias) return "The internet option needs an alias of your private ranges.";
      if (c.from.kind === "internet" && c.to.kind === "internet") return "Pick a different destination.";
    }
    if (step === "Traffic" && c.traffic === "custom" && PORT_PROTOCOLS.has(c.protocol) && c.port.trim() && !/^[\w.:-]+$/.test(c.port.trim())) {
      return "A port is a number, a range like 8000:8080, or a port alias.";
    }
    return null;
  };
  const problem = stepProblem();

  const zoneSelect = (value: string, onChange: (v: string) => void, label: string) => (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="" disabled>
        Choose…
      </option>
      {ifGroups.map((g) => (
        <optgroup key={g.label} label={g.label}>
          {g.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );

  const endpointStep = (side: "from" | "to") => {
    const ep = c[side];
    const setEp = side === "from" ? setFrom : (v: Endpoint) => set("to", v);
    const zoneValue = ep.kind === "zone" ? ep.value : "";
    const noInternet = !privates.length;
    const internetTip = noInternet
      ? "Needs an alias that lists only private ranges, such as 10.0.0.0/8, 172.16.0.0/12 and 192.168.0.0/16. Create one on the Aliases tab first."
      : side === "from"
        ? "Traffic coming from any public address. Matches everything except the private ranges in the alias you pick below."
        : "Any public address. Matches everything except your private ranges, so devices can browse without reaching your other networks.";
    return (
      <>
        <p>
          {side === "from" ? (
            <>Where does the traffic <b>start</b>?</>
          ) : (
            <>Where is the traffic <b>going</b>?</>
          )}
        </p>
        <div className="choices" role="radiogroup">
          {side === "to" && (
            <Choice
              on={ep.kind === "internet"}
              label="The internet"
              sub="Public addresses only"
              tip={internetTip}
              disabled={noInternet}
              onClick={() => setEp({ kind: "internet" })}
            />
          )}
          <Choice
            on={ep.kind === "zone"}
            label={side === "from" ? "Devices in a zone" : "A zone or network"}
            sub="An interface's or zone's network"
            tip={
              side === "from"
                ? "Devices on one interface's network, or on every network in a zone. The rule is checked where that traffic arrives."
                : "Devices on one interface's network, or on every network in a zone."
            }
            onClick={() => setEp({ kind: "zone", value: zoneValue || (side === "from" ? c.on : "") || zones[0]?.value || "" })}
          />
          {side === "to" && (
            <Choice
              on={ep.kind === "self"}
              label="This firewall"
              sub="DNS, web UI, NTP on OPNsense"
              tip="The firewall's own addresses on every interface. Use this for services OPNsense provides, like DNS or its web interface."
              onClick={() => setEp({ kind: "self" })}
            />
          )}
          <Choice
            on={ep.kind === "any"}
            label="Anywhere"
            sub="Any address"
            tip={
              side === "from"
                ? "Any source address. Pair it with the interface the rule is checked on below."
                : "Any destination, including your other networks and the internet."
            }
            onClick={() => setEp({ kind: "any" })}
          />
          <Choice
            on={ep.kind === "address"}
            label="A specific address"
            sub="A host, network or alias"
            tip="One IP like 192.168.1.10, a network like 10.0.20.0/24, or the name of an alias."
            onClick={() => setEp({ kind: "address", value: ep.kind === "address" ? ep.value : "" })}
          />
          {side === "from" && (
            <Choice
              on={ep.kind === "internet"}
              label="The internet"
              sub="Public addresses only"
              tip={internetTip}
              disabled={noInternet}
              onClick={() => setEp({ kind: "internet" })}
            />
          )}
        </div>

        {ep.kind === "zone" && (
          <label className="field">
            <span>
              Zone or network <Tip text="Zones are interface groups. Picking one covers the networks of all its interfaces." />
            </span>
            {zoneSelect(ep.value, (v) => setEp({ kind: "zone", value: v }), "Zone or network")}
          </label>
        )}
        {ep.kind === "address" && (
          <>
            <label className="field">
              <span>
                Address{" "}
                <Tip text="Pick a network, a firewall address or an alias, grouped by type. Choose “Type an address” to enter an IP or a network like 10.0.20.0/24." />
              </span>
              <select
                value={typed[side] || (ep.value && !knownAddr.has(ep.value)) ? "__typed" : ep.value}
                onChange={(e) => {
                  const v = e.target.value;
                  setTyped((cur) => ({ ...cur, [side]: v === "__typed" }));
                  setEp({ kind: "address", value: v === "__typed" ? "" : v });
                }}
              >
                <option value="" disabled>
                  Choose…
                </option>
                <option value="__typed">Type an address…</option>
                {addrGroups.map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
            {(typed[side] || (ep.value && !knownAddr.has(ep.value))) && (
              <label className="field">
                <span>
                  IP or network{" "}
                  <Tip text="One IP like 192.168.1.10, or a network in CIDR form like 10.0.20.0/24. You can also type an alias name." />
                </span>
                <input
                  value={ep.value}
                  onChange={(e) => setEp({ kind: "address", value: e.target.value })}
                  placeholder="192.168.1.10 or 10.0.20.0/24"
                  spellCheck={false}
                  autoFocus
                />
              </label>
            )}
          </>
        )}
        {ep.kind === "internet" && privates.length > 0 && (
          <label className="field">
            <span>
              Private ranges alias{" "}
              <Tip text="The internet is everything that isn't in this alias. It should list your private ranges (10/8, 172.16/12, 192.168/16)." />
            </span>
            <select value={internetAlias} onChange={(e) => setInternetAlias(e.target.value)}>
              {privates.map((p) => (
                <option key={p} value={p}>
                  Everything except {p}
                </option>
              ))}
            </select>
          </label>
        )}

        {side === "from" && (
          <label className="field">
            <span>
              Check this rule on{" "}
              <Tip text="OPNsense checks a rule where traffic enters the firewall. For traffic from a network, that's the network's own interface or zone. Floating rules are checked on every interface, before all others." />
            </span>
            <select
              value={c.on}
              onChange={(e) => {
                setOnTouched(true);
                set("on", e.target.value);
              }}
            >
              <option value="">Every interface (floating)</option>
              {ifGroups.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {c.from.kind === "zone" && c.on && c.on !== c.from.value && (
              <span className="hint warn-text">
                Traffic from {name(c.from.value)} usually enters on {name(c.from.value)}, so a rule on {name(c.on)} may never match.
              </span>
            )}
          </label>
        )}
      </>
    );
  };

  const finish = () => onFinish(built.fields, c.position);

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label="New rule">
      <div
        className="dialog wizard rule-wizard"
        style={drag.style}
        onMouseOver={tooltip.show}
        onFocus={tooltip.show}
        onMouseLeave={tooltip.hide}
        onBlur={tooltip.hide}
      >
        <header className="wizard-head drag-handle" {...drag.handleProps}>
          <div>
            <h3>New rule</h3>
            <ol className="steps">
              {STEPS.map((s, i) => (
                <li key={s} className={s === step ? "on" : i < idx ? "done" : undefined}>
                  {s}
                </li>
              ))}
            </ol>
          </div>
          <button className="icon-btn" onClick={onCancel} aria-label="Close">
            <CloseIcon />
          </button>
        </header>

        <div className="wizard-body" ref={bodyRef}>
          {step === "Action" && (
            <>
              <p>What should happen to the traffic this rule matches?</p>
              <div className="choices" role="radiogroup">
                {ACTIONS.map((a) => (
                  <Choice
                    key={a.id}
                    on={c.action === a.id}
                    label={a.label}
                    sub={a.sub}
                    tip={a.tip}
                    tone={a.id}
                    onClick={() => set("action", a.id)}
                  />
                ))}
              </div>
            </>
          )}

          {step === "From" && endpointStep("from")}
          {step === "To" && endpointStep("to")}

          {step === "Traffic" && (
            <>
              <p>Which kind of traffic?</p>
              <div className="choices" role="radiogroup">
                {TRAFFIC.map((t) => (
                  <Choice
                    key={t.id}
                    on={c.traffic === t.id}
                    label={t.label}
                    sub={t.port ? `${t.protocol} ${t.port}` : t.id === "all" ? "Any protocol" : t.id === "custom" ? "Your choice" : t.protocol}
                    tip={t.tip}
                    onClick={() => set("traffic", t.id)}
                  />
                ))}
              </div>
              {c.traffic === "custom" && (
                <div className="row">
                  <label className="field">
                    <span>
                      Protocol <Tip text="TCP for most services, UDP for things like DNS, VPNs and games. TCP/UDP covers both." />
                    </span>
                    <select value={c.protocol} onChange={(e) => set("protocol", e.target.value)}>
                      {PROTOCOLS.map((p) => (
                        <option key={p}>{p}</option>
                      ))}
                    </select>
                  </label>
                  {PORT_PROTOCOLS.has(c.protocol) && (
                    <label className="field grow">
                      <span>
                        Destination port{" "}
                        <Tip text="The port the service listens on: one port like 8443, a range like 8000:8080, or a port alias. Leave blank for any port." />
                      </span>
                      <input value={c.port} onChange={(e) => set("port", e.target.value)} placeholder="any" spellCheck={false} autoFocus />
                    </label>
                  )}
                </div>
              )}
              <div className="field">
                <span>
                  IP version <Tip text="Which IP version this rule covers. A rule for IPv4 doesn't affect IPv6 traffic, and the other way round." />
                </span>
                <div className="segmented" role="radiogroup" aria-label="IP version">
                  {IP_VERSIONS.map((v) => (
                    <button
                      type="button"
                      key={v.id}
                      role="radio"
                      aria-checked={c.ipprotocol === v.id}
                      className={c.ipprotocol === v.id ? "on" : undefined}
                      data-tip={v.tip}
                      onClick={() => set("ipprotocol", v.id)}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {step === "Finish" && (
            <>
              <div className={`rule-summary tone-${c.action}`}>{summary(c, name)}</div>
              <label className="field">
                <span>
                  Description <Tip text="Shown in the rules list and in OPNsense. Leave it as suggested or say why the rule exists." />
                </span>
                <input
                  value={c.description}
                  onChange={(e) => set("description", e.target.value)}
                  placeholder={suggestDescription(c, name)}
                  autoFocus
                />
              </label>
              <div className="field">
                <span>
                  Position{" "}
                  <Tip text="Rules are checked from the top, and the first match wins. Put exceptions above the broader rules they carve out of." />
                </span>
                <div className="segmented" role="radiogroup" aria-label="Position">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={c.position === "top"}
                    className={c.position === "top" ? "on" : undefined}
                    data-tip="Checked before the other rules on this interface or zone. Use this for exceptions."
                    onClick={() => set("position", "top")}
                  >
                    Top
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={c.position === "bottom"}
                    className={c.position === "bottom" ? "on" : undefined}
                    data-tip="Checked after the existing rules on this interface or zone. You can drag it anywhere later."
                    onClick={() => set("position", "bottom")}
                  >
                    Bottom
                  </button>
                </div>
              </div>
              <div className="row">
                {c.action === "pass" && (
                  <label className="field grow">
                    <span>
                      Send through{" "}
                      <Tip text="Policy routing. Pick a gateway, such as a VPN, to send this traffic out that way instead of the normal route. Leave it on Default unless you need this." />
                    </span>
                    <select value={c.gateway} onChange={(e) => set("gateway", e.target.value)}>
                      <option value="">Default (routing table)</option>
                      {options.gateways.map((g) => (
                        <option key={g.value} value={g.value}>
                          {g.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="field grow">
                  <span>
                    Active{" "}
                    <Tip text="Pick a schedule to only apply this rule at certain times, such as blocking the kids' VLAN at night. Outside the schedule the rule is skipped." />
                  </span>
                  <select value={c.sched} onChange={(e) => set("sched", e.target.value)}>
                    <option value="">Always</option>
                    {options.schedules.map((g) => (
                      <option key={g.value} value={g.value}>
                        During {g.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {c.action === "pass" && c.gateway && c.to.kind !== "internet" && c.to.kind !== "address" && (
                <p className="hint warn-text">
                  Traffic to your own networks also matches, so it would leave through {c.gateway} too. Going to “The internet”
                  avoids that.
                </p>
              )}
              {!options.schedules.length && firewallUrl && (
                <p className="hint">
                  No schedules on this firewall yet.{" "}
                  <button type="button" className="link" onClick={() => void openUrl(`${firewallUrl}/firewall_schedule.php`)}>
                    Create one in OPNsense
                  </button>
                </p>
              )}
              <div className="checks">
                <label className="check" data-tip="Record each match in the firewall log. Handy while testing a new rule.">
                  <input type="checkbox" checked={c.log} onChange={(e) => set("log", e.target.checked)} />
                  Log matching traffic
                </label>
                <label className="check" data-tip="Turn this off to stage the rule without it taking effect yet.">
                  <input type="checkbox" checked={c.enabled} onChange={(e) => set("enabled", e.target.checked)} />
                  Enabled
                </label>
              </div>
              {built.problems.map((p) => (
                <p key={p} className="error">
                  {p}
                </p>
              ))}
              <p className="hint">The rule is staged in the rules list. Nothing changes on the firewall until you review and apply.</p>
            </>
          )}
          {problem && <p className="error">{problem}</p>}
        </div>

        <footer className="wizard-foot">
          {idx > 0 && (
            <button className="btn" onClick={() => setStep(STEPS[idx - 1])}>
              Back
            </button>
          )}
          <button
            className="link"
            data-tip="Open the full rule editor with what you've picked so far, for options the wizard doesn't cover."
            onClick={() => onAdvanced(built.fields)}
          >
            Use the full editor
          </button>
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          {step !== "Finish" ? (
            <button className="btn primary" disabled={!!problem} onClick={() => setStep(STEPS[idx + 1])}>
              Next
            </button>
          ) : (
            <button className="btn primary" disabled={built.problems.length > 0} onClick={finish}>
              Stage rule
            </button>
          )}
        </footer>
      </div>
      {tooltip.node}
    </div>
  );
}
