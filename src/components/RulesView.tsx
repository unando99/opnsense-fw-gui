import { useCallback, useEffect, useMemo, useState } from "react";
import { api, errorMessage, type Firewall } from "../api";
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
import { ZoneMatrix } from "./ZoneMatrix";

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
  const [view, setView] = useState<"matrix" | "rules">("matrix");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRuleset(normalizeRuleset(await api.loadRuleset(firewall.id)));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [firewall.id]);

  useEffect(() => {
    setFilter(defaultFilter);
    setView("matrix");
    void load();
  }, [load]);

  const visible = useMemo(() => (ruleset ? filterRules(ruleset, filter) : []), [ruleset, filter]);
  const protocols = useMemo(
    () => Array.from(new Set((ruleset?.rules ?? []).map((r) => r.protocol.toUpperCase()))).sort(),
    [ruleset],
  );
  const set = <K extends keyof RuleFilter>(k: K, v: RuleFilter[K]) => setFilter((f) => ({ ...f, [k]: v }));
  const filtered = JSON.stringify({ ...filter }) !== JSON.stringify(defaultFilter);

  if (error && !ruleset) {
    return (
      <div className="rules-error">
        <p className="error">{error}</p>
        <button className="secondary" onClick={load}>
          Try again
        </button>
      </div>
    );
  }

  const tabs = (
    <div className="view-tabs" role="tablist">
      <button role="tab" aria-selected={view === "matrix"} className={view === "matrix" ? "on" : ""} onClick={() => setView("matrix")}>
        Zone matrix
      </button>
      <button role="tab" aria-selected={view === "rules"} className={view === "rules" ? "on" : ""} onClick={() => setView("rules")}>
        Rules{ruleset ? ` (${ruleset.rules.length})` : ""}
      </button>
      <span className="spacer" />
      <button className="secondary" onClick={load} disabled={loading}>
        {loading ? "Refreshing…" : "Refresh"}
      </button>
    </div>
  );

  if (view === "matrix") {
    return (
      <section className="rules">
        {tabs}
        {error && <p className="error">{error}</p>}
        {ruleset ? (
          <ZoneMatrix
            ruleset={ruleset}
            onOpenCell={(cell, from, to) => {
              setFilter({ ...defaultFilter, onlyKeys: { keys: cell.ruleKeys, label: `${from.label} → ${to.label}` } });
              setView("rules");
            }}
          />
        ) : (
          <p className="muted">{loading ? "Loading rules…" : ""}</p>
        )}
      </section>
    );
  }

  return (
    <section className="rules">
      {tabs}
      {filter.onlyKeys && (
        <div className="scope-banner">
          Showing the {filter.onlyKeys.keys.length} rule{filter.onlyKeys.keys.length === 1 ? "" : "s"} that decide{" "}
          <b>{filter.onlyKeys.label}</b>
          {filter.onlyKeys.keys.length === 0 && ". No rule matches, so OPNsense's default block applies."}
          <button className="link" onClick={() => setView("matrix")}>
            Back to matrix
          </button>
          <button className="link" onClick={() => set("onlyKeys", undefined)}>
            Show all rules
          </button>
        </div>
      )}
      <div className="toolbar">
        <select
          aria-label="Interface or zone"
          value={filter.scope}
          onChange={(e) => set("scope", e.target.value)}
          className="scope"
        >
          {SCOPE_GROUPS.map((g) => {
            const items = ruleset?.interfaces.filter((i) => i.type === g.type) ?? [];
            if (g.type === "any") return <option key="__any" value="__any">All rules</option>;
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

        <div className="chips" role="group" aria-label="Action">
          {ACTIONS.map((a) => {
            const on = filter.actions.includes(a);
            return (
              <button
                key={a}
                className={`chip action-${a}${on ? " on" : ""}`}
                aria-pressed={on}
                onClick={() =>
                  set("actions", on ? filter.actions.filter((x) => x !== a) : [...filter.actions, a])
                }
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

        <input
          type="search"
          className="search"
          placeholder="Search rules"
          value={filter.search}
          onChange={(e) => set("search", e.target.value)}
        />
      </div>

      <div className="toolbar secondary-row">
        <label className="checkbox">
          <input
            type="checkbox"
            checked={filter.showAutomatic}
            onChange={(e) => set("showAutomatic", e.target.checked)}
          />
          Automatic rules
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={filter.showDisabled} onChange={(e) => set("showDisabled", e.target.checked)} />
          Disabled rules
        </label>
        <span className="muted count">
          {ruleset ? `${visible.length} of ${ruleset.rules.length} rules` : loading ? "Loading rules…" : ""}
        </span>
        {filtered && (
          <button className="link" onClick={() => setFilter(defaultFilter)}>
            Clear filters
          </button>
        )}
      </div>
      {error && <p className="error">{error}</p>}

      <div className="grid-wrap">
        <table className="grid">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>Action</th>
              <th>Description</th>
              <th>Interface</th>
              <th>Dir</th>
              <th>IP</th>
              <th>Protocol</th>
              <th>Source</th>
              <th>Destination</th>
              <th>Category</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <RuleRow key={r.key} rule={r} />
            ))}
            {ruleset && !visible.length && (
              <tr>
                <td colSpan={10} className="empty-row">
                  No rules match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function RuleRow({ rule }: { rule: Rule }) {
  const cls = [!rule.enabled && "disabled", rule.readOnly && "automatic"].filter(Boolean).join(" ");
  return (
    <tr className={cls} title={rule.readOnly ? "Automatic rule, managed by OPNsense" : undefined}>
      <td className="num">{rule.position}</td>
      <td>
        <span className={`pill action-${rule.action}`}>{rule.action}</span>
        {!rule.quick && <span className="tag" title="Not quick: later rules can override this one">late</span>}
      </td>
      <td className="descr">
        {rule.description || <span className="muted">No description</span>}
        {!rule.enabled && <span className="tag">disabled</span>}
        {rule.readOnly && <span className="tag">automatic</span>}
        {rule.log && <span className="tag">log</span>}
      </td>
      <td>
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
          <span key={c} className="category" style={{ borderColor: rule.categoryColors[i] || undefined }}>
            {c}
          </span>
        ))}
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
