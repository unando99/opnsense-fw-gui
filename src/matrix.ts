/**
 * Zone matrix: a Unifi-style summary of what each zone may send to each other zone.
 *
 * Zones are OPNsense interface groups plus any interface that isn't in a group, and a
 * "This Firewall" destination for traffic to the firewall itself.
 *
 * For each source/destination pair we walk the enabled rules in evaluation order and keep
 * the ones that could match traffic entering from the source zone headed to the destination
 * zone. A rule that matches *all* such traffic decides the cell; rules before it that match
 * only *some* of it (a specific port, host or alias) are shown as exceptions. With no
 * deciding rule, OPNsense's default is to block.
 *
 * This is a summary, not a packet simulator: outbound (direction "out") rules, non-quick
 * rules, "match" rules and aliases we can't resolve are treated conservatively.
 */
import { aliasResolver, allPrivate, coverage, interfaceSubnets, parseCidr, type Cidr, type Resolved } from "./netaddr";
import type { InterfaceGroup, InterfaceOption, Rule, Ruleset } from "./rules";

/** Looks up what an address value (alias, network or host) contains. */
export interface AddressContext {
  knownIfs: Set<string>;
  isAlias: (value: string) => boolean;
  resolve: (value: string) => Resolved | null;
  /** Interface id → its networks, from the firewall's interface overview. */
  subnets: Map<string, Cidr[]>;
}

/** A zone's networks, or none when any member's networks are unknown. */
function zoneNets(zone: Zone, ctx: AddressContext): Cidr[] {
  if (!zone.members.length || !zone.members.every((m) => ctx.subnets.has(m))) return [];
  return zone.members.flatMap((m) => ctx.subnets.get(m)!);
}

export const FIREWALL_ZONE = "__firewall";

export interface Zone {
  id: string;
  label: string;
  /** Interfaces in this zone. Empty for the firewall pseudo-zone. */
  members: string[];
  kind: "group" | "interface" | "firewall";
  /** The internet side (WAN): anything that isn't a local network ends up here. */
  internet?: boolean;
}

/** "mixed" means member interfaces of a group zone get different results. */
export type Verdict = "allow" | "block" | "mixed";

export interface Cell {
  from: string;
  to: string;
  /** What happens to traffic that no exception catches. */
  verdict: Verdict;
  /** True when no rule decided the cell, so OPNsense's default block applies. */
  isDefault: boolean;
  /** The rule that decided the cell, if any. */
  decidingRule: Rule | null;
  /** Rules before the deciding one that apply to part of the traffic. */
  exceptions: Rule[];
  /** Keys of every rule involved, for "show these rules". */
  ruleKeys: string[];
}

export function buildZones(interfaces: InterfaceOption[], groups: InterfaceGroup[]): Zone[] {
  const grouped = new Set(groups.flatMap((g) => g.members));
  const labelOf = (v: string) => interfaces.find((i) => i.value === v)?.label ?? v.toUpperCase();
  const isWan = (v: string, label: string) => v === "wan" || /^wan\d*$/i.test(v) || /\bwan\b/i.test(label);
  const zones: Zone[] = [
    ...groups.map((g) => ({ id: g.name, label: labelOf(g.name), members: g.members, kind: "group" as const })),
    ...interfaces
      .filter((i) => i.type === "interface" && !grouped.has(i.value))
      .map((i) => ({
        id: i.value,
        label: i.label,
        members: [i.value],
        kind: "interface" as const,
        internet: isWan(i.value, i.label),
      })),
  ];
  return zones;
}

type Match = "all" | "some" | "none";

const ACTION_VERDICT: Record<string, Verdict> = { pass: "allow", block: "block", reject: "block" };

/** Does the rule's interface scope cover traffic entering from this zone? */
function interfaceMatch(rule: Rule, zone: Zone, groups: InterfaceGroup[]): Match {
  if (rule.direction === "out") return "none";
  const ifs = rule.interfaces;
  if (ifs.length === 0) return "all"; // floating, all interfaces
  // A rule on a group applies to each member interface.
  const covers = (iface: string) => {
    const hit = ifs.includes(iface) || groups.some((g) => ifs.includes(g.name) && g.members.includes(iface));
    return rule.interfaceNot ? !hit : hit;
  };
  const covered = zone.members.filter(covers).length;
  if (covered === 0) return "none";
  return covered === zone.members.length ? "all" : "some";
}

/** Does a source/destination field cover the whole zone, part of it, or none? */
function addressMatch(values: string[], not: boolean, zone: Zone, ctx: AddressContext): Match {
  if (values.includes("any")) return not ? "none" : "all";
  const firewall = zone.kind === "firewall";
  let all = false;
  let some = false;
  let noneKnown = true; // every value is known not to touch the zone
  for (const v of values) {
    if (v === "(self)" || (v.endsWith("ip") && ctx.knownIfs.has(v.slice(0, -2)))) {
      // An interface address or "This Firewall" means the firewall itself.
      if (firewall) {
        if (v === "(self)") all = true;
        else some = true;
        noneKnown = false;
      }
      continue;
    }
    if (zone.members.includes(v)) {
      all = true;
      noneKnown = false;
      continue;
    }
    if (ctx.knownIfs.has(v)) continue; // another interface's network
    const resolved = ctx.resolve(v);
    if (!resolved) {
      if (ctx.isAlias(v) || /[./:]/.test(v)) {
        some = true; // a hostname, range or alias we can't see into
        noneKnown = false;
      }
      continue;
    }
    let c: ReturnType<typeof coverage>;
    if (zone.internet) c = allPrivate(resolved) ? "none" : "unknown";
    else if (firewall) c = resolved.complete && resolved.cidrs.length === 0 ? "none" : "unknown";
    else c = coverage(resolved, zoneNets(zone, ctx));
    if (c === "all") all = true;
    if (c === "some" || c === "unknown") some = true;
    if (c !== "none") noneKnown = false;
  }
  if (not) {
    if (all) return "none";
    // Everything is excluded except what the list names; if it names nothing in this zone, the zone matches in full.
    if (noneKnown) return "all";
    // "Not private networks" style rules are how internet access is usually written:
    // everything they exclude is local, so the internet side matches in full.
    if (zone.internet && !values.some((v) => zone.members.includes(v))) return "all";
    return "some";
  }
  return all ? "all" : some ? "some" : "none";
}

function combine(...parts: Match[]): Match {
  if (parts.includes("none")) return "none";
  return parts.every((p) => p === "all") ? "all" : "some";
}

function ruleMatch(rule: Rule, from: Zone, to: Zone, groups: InterfaceGroup[], ctx: AddressContext): Match {
  if (!rule.enabled) return "none";
  const protocolAll = rule.protocol.toLowerCase() === "any" && !rule.source.port && !rule.destination.port;
  return combine(
    interfaceMatch(rule, from, groups),
    addressMatch(rule.source.values, rule.source.not, from, ctx),
    addressMatch(rule.destination.values, rule.destination.not, to, ctx),
    protocolAll && rule.quick ? "all" : "some",
  );
}

export function computeCell(
  rules: Rule[],
  from: Zone,
  to: Zone,
  groups: InterfaceGroup[],
  ctx: AddressContext,
): Cell {
  const exceptions: Rule[] = [];
  for (const rule of rules) {
    const verdict = ACTION_VERDICT[rule.action];
    if (!verdict) continue; // "match" rules don't pass or block
    // OPNsense's automatic rules (default deny, IPv6 ICMP, anti-lockout, ...) apply everywhere
    // and would show up as exceptions in every cell, so the matrix shows your own rules only.
    if (rule.readOnly) continue;
    const m = ruleMatch(rule, from, to, groups, ctx);
    if (m === "none") continue;
    if (m === "all") {
      return {
        from: from.id, to: to.id, verdict, isDefault: false, decidingRule: rule, exceptions,
        ruleKeys: [...exceptions, rule].map((r) => r.key),
      };
    }
    exceptions.push(rule);
  }
  return {
    from: from.id, to: to.id, verdict: "block", isDefault: true, decidingRule: null, exceptions,
    ruleKeys: exceptions.map((r) => r.key),
  };
}

/**
 * A group zone's members can each have their own rules, so evaluate each member
 * separately and merge: the cell keeps a single verdict only if every member agrees.
 */
function computeZoneCell(
  rules: Rule[],
  from: Zone,
  to: Zone,
  groups: InterfaceGroup[],
  ctx: AddressContext,
): Cell {
  if (from.members.length <= 1) return computeCell(rules, from, to, groups, ctx);
  const parts = from.members
    .filter((m) => !(to.kind === "interface" && to.id === m))
    .map((m) => computeCell(rules, { ...from, id: m, members: [m], kind: "interface" }, to, groups, ctx));
  if (!parts.length) return computeCell(rules, from, to, groups, ctx);
  const uniq = <T,>(xs: T[], key: (x: T) => string) => [...new Map(xs.map((x) => [key(x), x])).values()];
  const verdicts = new Set(parts.map((p) => p.verdict));
  const deciding = parts.map((p) => p.decidingRule).filter((r): r is Rule => !!r);
  return {
    from: from.id,
    to: to.id,
    verdict: verdicts.size === 1 ? parts[0].verdict : "mixed",
    isDefault: parts.every((p) => p.isDefault),
    decidingRule: uniq(deciding, (r) => r.key).length === 1 ? deciding[0] : null,
    exceptions: uniq(parts.flatMap((p) => p.exceptions), (r) => r.key),
    ruleKeys: [...new Set(parts.flatMap((p) => p.ruleKeys))],
  };
}

export interface Matrix {
  sources: Zone[];
  destinations: Zone[];
  cells: Map<string, Cell>;
}

export const cellKey = (from: string, to: string) => `${from}→${to}`;

export function buildMatrix(rs: Ruleset): Matrix {
  const subnets = interfaceSubnets(rs.interfaceInfo ?? []);
  const sources = buildZones(rs.interfaces, rs.groups);
  const firewall: Zone = { id: FIREWALL_ZONE, label: "This Firewall", members: [], kind: "firewall" };
  const destinations = [...sources, firewall];
  const knownIfs = new Set(rs.interfaces.filter((i) => i.type === "interface").map((i) => i.value));
  const fromAlias = aliasResolver(rs.aliasItems ?? [], subnets);
  const aliasNames = new Set([...rs.aliases, ...(rs.aliasItems ?? []).map((a) => String(a.name ?? ""))]);
  const ctx: AddressContext = {
    knownIfs,
    subnets,
    isAlias: (v) => aliasNames.has(v),
    resolve: (v) => {
      const cidr = parseCidr(v);
      if (cidr) return { cidrs: [cidr], complete: true };
      return aliasNames.has(v) || v.startsWith("__") ? fromAlias(v) : null;
    },
  };
  const cells = new Map<string, Cell>();
  for (const from of sources) {
    for (const to of destinations) {
      // Traffic within a single interface stays on its own network and never crosses the firewall.
      if (from.id === to.id && from.kind === "interface") continue;
      cells.set(cellKey(from.id, to.id), computeZoneCell(rs.rules, from, to, rs.groups, ctx));
    }
  }
  return { sources, destinations, cells };
}

/**
 * Short summary shown in a cell, e.g. "Allow" or "Block" with "2 exceptions".
 * The tone follows the verdict; `contrary` flags exceptions that do the opposite
 * (e.g. a port opened in an otherwise blocked path).
 */
export function describeCell(cell: Cell): {
  label: string;
  detail: string;
  tone: "allow" | "block" | "mixed";
  contrary: boolean;
} {
  if (cell.verdict === "mixed") {
    return { label: "Mixed", detail: "varies by interface", tone: "mixed", contrary: false };
  }
  const contrary = cell.exceptions.some((r) => ACTION_VERDICT[r.action] !== cell.verdict);
  const n = cell.exceptions.length;
  const detail = n ? `${n} exception${n === 1 ? "" : "s"}` : cell.isDefault ? "default" : "";
  return { label: cell.verdict === "allow" ? "Allow" : "Block", detail, tone: cell.verdict, contrary };
}

/**
 * Zones that can reach the firewall itself now but would no longer be fully allowed to
 * after a change. If the app's computer is in one of them, applying could lock it out.
 */
export function lostFirewallAccess(before: Ruleset, after: Ruleset): Zone[] {
  const a = buildMatrix(before);
  const b = buildMatrix(after);
  return a.sources.filter((z) => {
    const was = a.cells.get(cellKey(z.id, FIREWALL_ZONE));
    const now = b.cells.get(cellKey(z.id, FIREWALL_ZONE));
    return was?.verdict === "allow" && now?.verdict !== "allow";
  });
}
