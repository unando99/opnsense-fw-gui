import { useMemo } from "react";
import { buildMatrix, cellKey, describeCell, type Cell, type Zone } from "../matrix";
import type { Ruleset } from "../rules";

interface Props {
  ruleset: Ruleset;
  onOpenCell: (cell: Cell, from: Zone, to: Zone) => void;
}

export function ZoneMatrix({ ruleset, onOpenCell }: Props) {
  const matrix = useMemo(() => buildMatrix(ruleset), [ruleset]);

  if (!matrix.sources.length) {
    return <p className="muted">No interfaces found on this firewall.</p>;
  }

  return (
    <div className="matrix-wrap">
      <table className="matrix">
        <colgroup>
          <col className="head-col" />
          {matrix.destinations.map((z) => (
            <col key={z.id} className="zone-col" />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th className="corner">
              <span className="axis-to">Destination →</span>
              <span className="axis-from">Source ↓</span>
            </th>
            {matrix.destinations.map((z) => (
              <th key={z.id} scope="col" className={`zone zone-${z.kind}`}>
                {z.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.sources.map((from) => (
            <tr key={from.id}>
              <th scope="row" className={`zone zone-${from.kind}`}>
                {from.label}
                {from.kind === "group" && <span className="members">{from.members.join(", ")}</span>}
              </th>
              {matrix.destinations.map((to) => {
                const cell = matrix.cells.get(cellKey(from.id, to.id));
                if (!cell) {
                  return (
                    <td key={to.id} className="self" title="Traffic within one network doesn't cross the firewall">
                      –
                    </td>
                  );
                }
                const d = describeCell(cell);
                return (
                  <td key={to.id} className="cell-td">
                    <button
                      className={`cell tone-${d.tone}${cell.isDefault ? " is-default" : ""}`}
                      onClick={() => onOpenCell(cell, from, to)}
                      title={`${from.label} → ${to.label}: ${d.label}${d.detail ? `, ${d.detail}` : ""}. Click to see the rules.`}
                    >
                      <span className="verdict">{d.label}</span>
                      {d.detail && (
                        <span className="detail">
                          {d.contrary && <span className="dot" aria-label="includes opposite rules" />}
                          {d.detail}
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
      <p className="legend muted">
        <span className="swatch tone-allow" /> Allow <span className="swatch tone-block" /> Block{" "}
        <span className="swatch tone-mixed" /> Varies by interface in a group.{" "}
        <span className="dot" /> Some exceptions do the opposite, like a port opened through a block. Each cell shows what happens to traffic
        from the row's zone to the column's zone. Exceptions are narrower rules, such as one port or host, that are
        checked first. "default" means no rule matched, so OPNsense blocks it. Outbound-direction rules aren't
        included.
      </p>
    </div>
  );
}
