import { useMemo } from "react";
import { buildMatrix, cellKey, describeCell, type Cell, type Zone } from "../matrix";
import type { Ruleset } from "../rules";

interface Props {
  ruleset: Ruleset;
  /** The highlighted cell, as `cellKey(from, to)`. */
  selected: string | null;
  onSelect: (cell: Cell, from: Zone, to: Zone) => void;
}

export function ZoneMatrix({ ruleset, selected, onSelect }: Props) {
  const matrix = useMemo(() => buildMatrix(ruleset), [ruleset]);

  if (!matrix.sources.length) {
    return <p className="muted pad">No interfaces found on this firewall.</p>;
  }

  return (
    <div className="matrix-wrap">
      <table className="matrix">
        <thead>
          <tr>
            <th className="corner">
              <span>From ↓ / To →</span>
            </th>
            {matrix.destinations.map((z) => (
              <th key={z.id} scope="col" className={`zone zone-${z.kind}`} title={z.members.join(", ")}>
                {z.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.sources.map((from) => (
            <tr key={from.id}>
              <th scope="row" className={`zone zone-${from.kind}`} title={from.members.join(", ")}>
                {from.label}
              </th>
              {matrix.destinations.map((to) => {
                const key = cellKey(from.id, to.id);
                const cell = matrix.cells.get(key);
                if (!cell) {
                  return <td key={to.id} className="self" title="Traffic within one network doesn't cross the firewall" />;
                }
                const d = describeCell(cell);
                const n = cell.exceptions.length;
                return (
                  <td key={to.id}>
                    <button
                      className={`cell tone-${d.tone}${cell.isDefault ? " is-default" : ""}${selected === key ? " selected" : ""}`}
                      aria-pressed={selected === key}
                      onClick={() => onSelect(cell, from, to)}
                      title={`${from.label} → ${to.label}: ${d.label}${d.detail ? ` (${d.detail})` : ""}`}
                    >
                      {d.label}
                      {n > 0 && (
                        <span className={`badge${d.contrary ? " contrary" : ""}`} aria-label={d.detail}>
                          {n}
                        </span>
                      )}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="legend">
        <span>
          <i className="swatch tone-allow" /> Allow
        </span>
        <span>
          <i className="swatch tone-block" /> Block
        </span>
        <span>
          <i className="swatch tone-mixed" /> Mixed
        </span>
        <span>
          <i className="swatch dashed" /> Default
        </span>
        <span>
          <i className="badge contrary">n</i> Exceptions that do the opposite
        </span>
        {!ruleset.interfaceInfo?.length && (
          <span className="warn-text" title="Add the Status: Interfaces privilege to this API key's user so aliases can be compared with each zone's subnets.">
            Zone subnets unavailable: aliases count as partial
          </span>
        )}
        <span
          className="info"
          title={
            "Each cell shows what happens to traffic from the row's zone to the column's zone, " +
            "decided by the first rule that covers all of it. Numbers count narrower rules checked first, " +
            "such as one port or host. Default means no rule matched, so OPNsense blocks it. " +
            "OPNsense's automatic rules are left out. Host and network aliases are compared with each zone's subnets " +
            "(IPv4-only aliases count for IPv4); URL, GeoIP and hostname entries can't be checked, so they count as narrower rules. " +
            "A rule to \"not\" an alias of private networks counts as full internet access. " +
            "Mixed means interfaces in a group get different results. Outbound-direction rules aren't included."
          }
        >
          How is this worked out?
        </span>
      </div>
    </div>
  );
}
