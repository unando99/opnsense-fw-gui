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
  return `${verb} ${c.traffic === "all" ? "all " : ""}${ip} ${traffic} from ${endpointName(c.from, name)} to ${endpointName(c.to, name)}, ${where}.`;
}
