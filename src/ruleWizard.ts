/**
 * The "New rule" wizard's choices and how they turn into rule fields.
 * Kept separate from the dialog so the mapping can be tested.
 */
import type { Ruleset } from "./rules";
import { aliasResolver, allPrivate, interfaceSubnets } from "./netaddr";
import type { RuleFields } from "./staging";

export type WizardAction = "pass" | "block" | "reject";

export type Endpoint =
  | { kind: "any" }
  /** Devices on an interface, or on every member of a zone (group). */
  | { kind: "zone"; value: string }
  /** The firewall's own addresses. */
  | { kind: "self" }
  /** Everything outside the private ranges. */
  | { kind: "internet" }
  | { kind: "address"; value: string };

export interface TrafficPreset {
  id: string;
  label: string;
  protocol: string;
  port: string;
  tip: string;
}

export const TRAFFIC: TrafficPreset[] = [
  { id: "all", label: "All traffic", protocol: "any", port: "", tip: "Every protocol and port. The usual choice for a broad allow or block." },
  { id: "https", label: "Web (HTTPS)", protocol: "TCP", port: "443", tip: "Secure websites and most app traffic. TCP port 443." },
  { id: "http", label: "Web (HTTP)", protocol: "TCP", port: "80", tip: "Unencrypted websites. TCP port 80." },
  { id: "dns", label: "DNS", protocol: "TCP/UDP", port: "53", tip: "Name lookups. TCP and UDP port 53. Use this to let devices reach a DNS server." },
  { id: "ntp", label: "Time (NTP)", protocol: "UDP", port: "123", tip: "Clock sync. UDP port 123." },
  { id: "ssh", label: "SSH", protocol: "TCP", port: "22", tip: "Remote shell logins. TCP port 22." },
  { id: "ping", label: "Ping", protocol: "ICMP", port: "", tip: "ICMP, used by ping and some network diagnostics." },
  { id: "custom", label: "Custom", protocol: "TCP", port: "", tip: "Pick the protocol and type a port, a range like 8000:8080, or a port alias." },
];

export const PORT_PROTOCOLS = new Set(["TCP", "UDP", "TCP/UDP"]);

export interface WizardChoices {
  action: WizardAction;
  /** Interface or group the rule is attached to; "" makes it floating. */
  on: string;
  from: Endpoint;
  to: Endpoint;
  traffic: string;
  protocol: string;
  port: string;
  ipprotocol: "inet" | "inet6" | "inet46";
  log: boolean;
  enabled: boolean;
  description: string;
  position: "top" | "bottom";
  /** Policy routing gateway; "" uses the routing table. */
  gateway: string;
  /** Schedule name; "" means always. */
  sched: string;
}

export const defaultChoices = (on: string): WizardChoices => ({
  action: "pass",
  on,
  from: on ? { kind: "zone", value: on } : { kind: "any" },
  to: { kind: "any" },
  traffic: "all",
  protocol: "TCP",
  port: "",
  ipprotocol: "inet",
  log: false,
  enabled: true,
  description: "",
  position: "bottom",
  gateway: "",
  sched: "",
});

/** Aliases that hold only private ranges, usable for "not private" = internet. */
export function privateAliases(rs: Ruleset): string[] {
  const resolve = aliasResolver(rs.aliasItems ?? [], interfaceSubnets(rs.interfaceInfo ?? []));
  return (rs.aliasItems ?? [])
    .map((a) => String(a.name ?? ""))
    .filter((n) => {
      if (!n) return false;
      const r = resolve(n);
      return !!r && allPrivate(r);
    })
    .sort((a, b) => score(b) - score(a) || a.localeCompare(b));
}
// Prefer names that say what they are.
const score = (n: string) => (/rfc1918|private|internal|local|lan/i.test(n) ? 1 : 0);

/** Network values for a zone: its own net, or each member's net for a group. */
export function zoneNetValues(rs: Ruleset, zone: string): string[] {
  const group = rs.groups.find((g) => g.name === zone);
  return group ? group.members : [zone];
}

export interface Built {
  fields: RuleFields;
  /** Problems that stop the rule from being created. */
  problems: string[];
}

function endpointFields(rs: Ruleset, ep: Endpoint, internetAlias: string | null, problems: string[]) {
  switch (ep.kind) {
    case "any":
      return { net: "any", not: "0" };
    case "zone":
      return { net: zoneNetValues(rs, ep.value).join(","), not: "0" };
    case "self":
      return { net: "(self)", not: "0" };
    case "internet":
      if (!internetAlias) problems.push("Internet needs an alias that lists your private ranges.");
      return { net: internetAlias ?? "any", not: internetAlias ? "1" : "0" };
    case "address":
      if (!ep.value.trim()) problems.push("Enter an address, network or alias.");
      return { net: ep.value.trim() || "any", not: "0" };
  }
}

export function buildRule(
  rs: Ruleset,
  c: WizardChoices,
  internetAlias: string | null,
  name: (v: string) => string = (v) => v,
): Built {
  const problems: string[] = [];
  const preset = TRAFFIC.find((t) => t.id === c.traffic) ?? TRAFFIC[0];
  let protocol = c.traffic === "custom" ? c.protocol : preset.protocol;
  if (protocol === "ICMP" && c.ipprotocol === "inet6") protocol = "IPV6-ICMP";
  const port = c.traffic === "custom" ? c.port.trim() : preset.port;
  if (c.traffic === "custom" && PORT_PROTOCOLS.has(protocol) && port && !/^[\w.:-]+$/.test(port)) {
    problems.push("A port is a number, a range like 8000:8080, or a port alias.");
  }
  if (c.from.kind === "internet" && c.to.kind === "internet") problems.push("Pick a different source or destination.");
  const src = endpointFields(rs, c.from, internetAlias, problems);
  const dst = endpointFields(rs, c.to, internetAlias, problems);
  return {
    problems,
    fields: {
      enabled: c.enabled ? "1" : "0",
      action: c.action,
      quick: "1",
      interface: c.on,
      interfacenot: "0",
      direction: "in",
      ipprotocol: c.ipprotocol,
      protocol,
      source_net: src.net,
      source_not: src.not,
      source_port: "",
      destination_net: dst.net,
      destination_not: dst.not,
      destination_port: PORT_PROTOCOLS.has(protocol) ? port : "",
      log: c.log ? "1" : "0",
      gateway: c.action === "pass" ? c.gateway : "",
      sched: c.sched,
      description: c.description.trim() || suggestDescription(c, name),
    },
  };
}

/** A readable name for an endpoint, for descriptions and the summary. */
export function endpointName(ep: Endpoint, name: (v: string) => string): string {
  switch (ep.kind) {
    case "any":
      return "anywhere";
    case "zone":
      return name(ep.value);
    case "self":
      return "the firewall";
    case "internet":
      return "the internet";
    case "address":
      return ep.value.trim() || "an address";
  }
}

export function trafficName(c: WizardChoices): string {
  if (c.traffic !== "custom") return (TRAFFIC.find((t) => t.id === c.traffic) ?? TRAFFIC[0]).label;
  return PORT_PROTOCOLS.has(c.protocol) && c.port.trim() ? `${c.protocol} port ${c.port.trim()}` : c.protocol;
}

export function suggestDescription(c: WizardChoices, name: (v: string) => string): string {
  const verb = c.action === "pass" ? "Allow" : "Block";
  const what = c.traffic === "all" ? "" : ` ${trafficName(c)}`;
  const to = endpointName(c.to, name);
  if (c.from.kind === "any") return `${verb}${what} to ${to}`;
  return `${verb}${what}${what ? " from" : ""} ${endpointName(c.from, name)} to ${to}`;
}

/** One plain sentence describing what the rule does. */
export function summary(c: WizardChoices, name: (v: string) => string): string {
  const verb = c.action === "pass" ? "Allow" : c.action === "block" ? "Silently drop" : "Refuse";
  const traffic = c.traffic === "all" ? "traffic" : trafficName(c);
  const ip = c.ipprotocol === "inet" ? "IPv4" : c.ipprotocol === "inet6" ? "IPv6" : "IPv4 and IPv6";
  const where = c.on ? `arriving on ${name(c.on)}` : "on any interface (floating)";
  const via = c.action === "pass" && c.gateway ? `, sent out through ${c.gateway}` : "";
  const when = c.sched ? ` Only during the ${c.sched} schedule.` : "";
  return `${verb} ${c.traffic === "all" ? "all " : ""}${ip} ${traffic} from ${endpointName(c.from, name)} to ${endpointName(c.to, name)}, ${where}${via}.${when}`;
}

/* ---------- grouped pickers ---------- */

export type IfKind = "Zones" | "Interfaces" | "VLANs" | "VPN" | "Internet";
export const IF_KINDS: IfKind[] = ["Zones", "Interfaces", "VLANs", "VPN", "Internet"];

const VPN_DEVICE = /^(wg|ovpn|tun|tap|ipsec|enc|gif|gre|zt)/i;
const VPN_NAME = /\b(vpn|wireguard|wg\d*|openvpn|ipsec|tailscale|zerotier|mullvad)\b/i;

/** Sorts an interface or group into the kind of network it is, using its device name where known. */
export function interfaceKind(rs: Ruleset, value: string, label: string, type: string): IfKind {
  const info = (rs.interfaceInfo ?? []).find((r) => String(r.identifier ?? r.if ?? "") === value);
  const device = String(info?.device ?? info?.if ?? "");
  if (["openvpn", "wireguard", "enc0", "ipsec"].includes(value) || VPN_DEVICE.test(device) || VPN_NAME.test(label.replace(/_/g, " "))) {
    return "VPN";
  }
  if (type === "group") return "Zones";
  if (value === "wan" || /^wan\d*$/i.test(value) || /\bwan\b/i.test(label.replace(/_/g, " "))) return "Internet";
  const tag = info?.vlan_tag ?? info?.vlan;
  if ((tag !== undefined && tag !== null && String(tag) !== "" && String(tag) !== "0") || /vlan|\.\d+$/i.test(device) || /vlan/i.test(label)) {
    return "VLANs";
  }
  return "Interfaces";
}

export interface OptionGroup {
  label: string;
  options: { value: string; label: string }[];
}

/** Zones and interfaces, grouped by kind, in a fixed order. */
export function groupedInterfaces(rs: Ruleset): OptionGroup[] {
  const groups = new Map<IfKind, { value: string; label: string }[]>();
  for (const i of rs.interfaces) {
    if (i.type !== "interface" && i.type !== "group") continue;
    const kind = interfaceKind(rs, i.value, i.label, i.type);
    groups.set(kind, [...(groups.get(kind) ?? []), { value: i.value, label: i.label }]);
  }
  return IF_KINDS.filter((k) => groups.has(k)).map((k) => ({
    label: k,
    options: groups.get(k)!.sort((a, b) => a.label.localeCompare(b.label)),
  }));
}

const NET_GROUP: Record<IfKind, string> = {
  Zones: "Zone networks",
  Interfaces: "Interface networks",
  VLANs: "VLAN networks",
  VPN: "VPN networks",
  Internet: "WAN networks",
};

const ALIAS_KIND: [RegExp, string][] = [
  [/^host/i, "Host aliases"],
  [/^network(group)?$/i, "Network aliases"],
  [/^(url|urltable)/i, "URL list aliases"],
  [/^geoip/i, "GeoIP aliases"],
];

/**
 * Address choices for a source or destination: each interface's network and
 * address, grouped like the interface list, then aliases by type. Port aliases
 * are left out because they aren't addresses.
 */
export function groupedAddresses(rs: Ruleset, networks: Record<string, { items?: Record<string, string> }> | null): OptionGroup[] {
  const nets = networks?.networks?.items ?? {};
  const byIf = new Map(rs.interfaces.map((i) => [i.value, i]));
  const buckets = new Map<string, { value: string; label: string }[]>();
  const put = (group: string, value: string, label: string) => buckets.set(group, [...(buckets.get(group) ?? []), { value, label }]);
  for (const [value, label] of Object.entries(nets)) {
    if (value === "any" || value === "(self)") continue;
    const own = byIf.get(value);
    const base = !own && value.endsWith("ip") ? byIf.get(value.slice(0, -2)) : undefined;
    const i = own ?? base;
    if (!i) {
      put("Other networks", value, label);
      continue;
    }
    const kind = interfaceKind(rs, i.value, i.label, i.type);
    put(own ? NET_GROUP[kind] : "Firewall addresses", value, label);
  }
  const types = new Map((rs.aliasItems ?? []).map((a) => [String(a.name ?? ""), String(a["%type"] ?? a.type ?? "")]));
  for (const [value, label] of Object.entries(networks?.aliases?.items ?? {})) {
    const t = types.get(value) ?? "";
    if (/^port/i.test(t)) continue;
    put(ALIAS_KIND.find(([re]) => re.test(t))?.[1] ?? "Other aliases", value, label);
  }
  const order = [
    "Zone networks",
    "Interface networks",
    "VLAN networks",
    "VPN networks",
    "WAN networks",
    "Firewall addresses",
    "Other networks",
    "Host aliases",
    "Network aliases",
    "URL list aliases",
    "GeoIP aliases",
    "Other aliases",
  ];
  return order
    .filter((g) => buckets.has(g))
    .map((g) => ({ label: g, options: buckets.get(g)!.sort((a, b) => a.label.localeCompare(b.label)) }));
}
