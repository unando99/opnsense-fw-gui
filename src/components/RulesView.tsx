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
import { cellKey } from "../matrix";
import { CloseIcon, RefreshIcon, SearchIcon } from "./Icons";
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
  const [selectedCell, setSelectedCell] = useState<string | null>(null);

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
    setSelectedCell(null);
    void load();
  }, [load]);

  const visible = useMemo(() => (ruleset ? filterRules(ruleset, filter) : []), [ruleset, filter]);
  const protocols = useMemo(
    () => Array.from(new Set((ruleset?.rules ?? []).map((r) => r.protocol.toUpperCase()))).sort(),
    [ruleset],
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
      <section className="card">
        <header className="card-head">
          <h3>Zone matrix</h3>
          <span className="muted hint">Click a cell to see its rules</span>
          <span className="spacer" />
          <button className="icon-btn" onClick={load} disabled={loading} title="Reload from firewall" aria-label="Reload from firewall">
            <span className={loading ? "spin" : undefined}>
              <RefreshIcon />
            </span>
          </button>
        </header>
        {ruleset ? (
          <ZoneMatrix
            ruleset={ruleset}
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

      <section className="card rules-card">
        <header className="card-head">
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
            {ruleset ? `${visible.length} of ${ruleset.rules.length}` : ""}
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
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <RuleRow key={r.key} rule={r} />
              ))}
              {ruleset && !visible.length && (
                <tr>
                  <td colSpan={10} className="empty-row">
                    {filter.onlyKeys && filter.onlyKeys.keys.length === 0
                      ? "No rule matches this traffic, so OPNsense's default block applies."
                      : "No rules match these filters."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function RuleRow({ rule }: { rule: Rule }) {
  const cls = [!rule.enabled && "disabled", rule.readOnly && "automatic"].filter(Boolean).join(" ");
  return (
    <tr className={cls} title={rule.readOnly ? "Automatic rule, managed by OPNsense" : undefined}>
      <td className="num">{rule.position}</td>
      <td>
        <span className={`pill action-${rule.action}`}>{rule.action}</span>
      </td>
      <td className="descr">
        {rule.description || <span className="muted">No description</span>}
        {!rule.quick && <span className="tag" title="Not quick: later rules can override this one">late</span>}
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
          <span key={c} className="category" style={{ borderLeftColor: rule.categoryColors[i] || undefined }}>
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
