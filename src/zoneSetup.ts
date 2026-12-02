/**
 * Zone setup: moving from per-VLAN interfaces with their own rules to zones
 * (OPNsense interface groups) that share rules.
 *
 * 1. Interfaces that aren't in any group are candidates.
 * 2. Interfaces whose rule lists are the same (once references to their own
 *    network and address are generalised) are suggested as one zone.
 * 3. For each new zone, rules that every member has, in the same order, from
 *    the top of each member's list, can become one zone rule. Only that common
 *    prefix is offered: zone rules are checked before interface rules, so
 *    moving anything further down could change which rule matches first.
 *
 * Creating a group on its own changes no filtering; only the rule changes do,
 * and those go through the usual review and apply.
 */
import type { Rule, Ruleset } from "./rules";
import { fieldsOf, type RuleFields } from "./staging";

export interface Candidate {
  value: string;
  label: string;
  ruleCount: number;
  internet: boolean;
}

export interface ZonePlan {
  /** Temporary id while editing. */
  id: string;
  name: string;
  members: string[];
}

/** One rule shared by all members of a zone. */
export interface SharedRule {
  /** Fields for the new zone rule. */
  fields: RuleFields;
  /** Matching rule keys on each member, removed when the zone rule is added. */
  replaces: string[];
  /** Why the zone rule matches more than the originals, if it does. */
  looser: string | null;
  description: string;
}

const SPECIAL = new Set(["lo0", "enc0", "openvpn", "wireguard"]);
const isInternet = (v: string, label: string) => v === "wan" || /^wan\d*$/i.test(v) || /\bwan\b/i.test(label);

/** Interfaces not in any group, with how many rules each has of its own. */
export function zoneCandidates(rs: Ruleset): Candidate[] {
  const grouped = new Set(rs.groups.flatMap((g) => g.members));
  return rs.interfaces
    .filter((i) => i.type === "interface" && !grouped.has(i.value) && !SPECIAL.has(i.value))
    .map((i) => ({
      value: i.value,
      label: i.label,
      ruleCount: ownRules(rs, i.value).length,
      internet: isInternet(i.value, i.label),
    }));
}

/** Whether to suggest zone setup: several local interfaces with rules and no multi-member zones. */
export function suggestsZoneSetup(rs: Ruleset): boolean {
  const local = zoneCandidates(rs).filter((c) => !c.internet && c.ruleCount > 0);
  return local.length >= 2;
}

function ownRules(rs: Ruleset, iface: string): Rule[] {
  return rs.rules.filter(
    (r) => !r.readOnly && !r.pending?.includes("deleted") && !r.interfaceNot && r.interfaces.length === 1 && r.interfaces[0] === iface,
  );
}

const NET = "$net";
const IP = "$ip";

/** Rule fields with the interface's own network/address replaced by placeholders. */
function generalised(r: Rule, iface: string): RuleFields {
  const f = fieldsOf(r);
  const swap = (v: string) =>
    v
      .split(",")
      .map((x) => (x === iface ? NET : x === `${iface}ip` ? IP : x))
      .join(",");
  return { ...f, interface: "", description: "", source_net: swap(f.source_net), destination_net: swap(f.destination_net) };
}

const signature = (f: RuleFields) => JSON.stringify(Object.keys(f).sort().map((k) => [k, f[k]]));

/** Groups interfaces whose rule lists match, and names each group from its members. */
export function suggestZones(rs: Ruleset, existingNames: string[]): ZonePlan[] {
  const cands = zoneCandidates(rs).filter((c) => !c.internet);
  const bySig = new Map<string, Candidate[]>();
  for (const c of cands) {
    const sig = ownRules(rs, c.value)
      .map((r) => signature(generalised(r, c.value)))
      .join("|");
    bySig.set(sig, [...(bySig.get(sig) ?? []), c]);
  }
  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  const plans: ZonePlan[] = [];
  let n = 1;
  const placed = new Set<string>();
  const add = (members: Candidate[], name: string) => {
    const unique = uniqueName(name, taken);
    taken.add(unique.toLowerCase());
    members.forEach((m) => placed.add(m.value));
    plans.push({ id: `z${n++}`, name: unique, members: members.map((m) => m.value) });
  };
  // Same rules: the strongest sign that interfaces belong together.
  for (const members of bySig.values()) {
    if (members.length >= 2) add(members, guessName(members.map((m) => m.label)));
  }
  // Then similar names (e.g. IoT_Cams and IoT_Plugs).
  for (const [re, name] of KEYWORDS) {
    const members = cands.filter((c) => !placed.has(c.value) && re.test(c.label));
    if (members.length >= 2) add(members, name);
  }
  return plans;
}

const KEYWORDS: [RegExp, string][] = [
  [/iot|smart|camera|cam\b/i, "IoT"],
  [/guest|visitor/i, "Guest"],
  [/mgmt|manage|admin/i, "Management"],
  [/server|dmz|prod|srv/i, "Servers"],
  [/lab|test|dev/i, "Lab"],
  [/vpn|wg|wireguard|tunnel/i, "VPN"],
  [/lan|home|trust|user|office/i, "Trusted"],
];

function guessName(labels: string[]): string {
  for (const [re, name] of KEYWORDS) if (labels.every((l) => re.test(l))) return name;
  for (const [re, name] of KEYWORDS) if (labels.some((l) => re.test(l))) return name;
  return "Zone";
}

function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  let i = 1;
  // OPNsense group names may not end in a digit, so suffix with letters.
  while (taken.has(name.toLowerCase())) name = `${base}_${String.fromCharCode(96 + ++i)}`;
  return name;
}

/** OPNsense's rules for interface group names. */
export function zoneNameProblem(name: string, others: string[]): string | null {
  if (!name) return "Give the zone a name.";
  if (name.length > 15) return "Use 15 characters or fewer.";
  if (!/^[a-zA-Z0-9_]+$/.test(name)) return "Use only letters, digits and underscores.";
  if (/\d$/.test(name)) return "The name can't end in a digit.";
  if (others.some((o) => o.toLowerCase() === name.toLowerCase())) return "Another zone or interface already has this name.";
  return null;
}

/**
 * Rules every member has, in the same order, starting from the top of each
 * member's list. References to a member's own network become "any" and to its
 * own address become "This Firewall"; those are flagged as looser.
 */
export function sharedRules(rs: Ruleset, zone: ZonePlan): SharedRule[] {
  if (zone.members.length < 2) return [];
  const lists = zone.members.map((m) => ownRules(rs, m));
  const len = Math.min(...lists.map((l) => l.length));
  const out: SharedRule[] = [];
  for (let i = 0; i < len; i++) {
    const gens = lists.map((l, mi) => generalised(l[i], zone.members[mi]));
    const sig = signature(gens[0]);
    if (!gens.every((g) => signature(g) === sig)) break;
    const g = gens[0];
    const notes: string[] = [];
    const replace = (v: string, side: string) =>
      v
        .split(",")
        .map((x) => {
          if (x === NET) {
            notes.push(side === "source" ? "source becomes any (was each interface's own network)" : "destination becomes any (was each interface's own network)");
            return "any";
          }
          if (x === IP) {
            notes.push(`${side} becomes This Firewall (was each interface's own address)`);
            return "(self)";
          }
          return x;
        })
        .join(",");
    const fields: RuleFields = {
      ...g,
      interface: zone.name,
      source_net: replace(g.source_net, "source"),
      destination_net: replace(g.destination_net, "destination"),
      description: commonDescription(lists.map((l) => l[i].description)),
    };
    out.push({
      fields,
      replaces: lists.map((l) => l[i].key),
      looser: notes.length ? notes.join("; ") : null,
      description: fields.description || `rule ${i + 1}`,
    });
  }
  return out;
}

function commonDescription(descs: string[]): string {
  if (descs.every((d) => d === descs[0])) return descs[0];
  // Use the first description, dropping words that name a single member (e.g. "VLAN20 to internet").
  const words = descs.map((d) => d.split(/\s+/));
  const shared = words[0].filter((w) => words.every((ws) => ws.includes(w)));
  return shared.length >= 2 ? shared.join(" ") : descs[0];
}
