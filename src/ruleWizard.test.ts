import { describe, expect, it } from "vitest";
import type { Ruleset } from "./rules";
import { buildRule, defaultChoices, groupedAddresses, groupedInterfaces, privateAliases, suggestDescription, summary } from "./ruleWizard";

const rs: Ruleset = {
  rules: [],
  interfaces: [
    { value: "lan", label: "LAN", type: "interface" },
    { value: "opt1", label: "IoT", type: "interface" },
    { value: "opt2", label: "Cams", type: "interface" },
    { value: "IoT_zone", label: "IoT_zone", type: "group" },
  ],
  groups: [{ name: "IoT_zone", members: ["opt1", "opt2"] }],
  categories: [],
  aliases: ["RFC1918", "web"],
  aliasItems: [
    { name: "RFC1918", type: "network", content: "10.0.0.0/8\n172.16.0.0/12\n192.168.0.0/16" },
    { name: "web", type: "host", content: "8.8.8.8" },
  ],
};
const name = (v: string) => rs.interfaces.find((i) => i.value === v)?.label ?? v;

describe("rule wizard", () => {
  it("finds aliases of private ranges", () => {
    expect(privateAliases(rs)).toEqual(["RFC1918"]);
  });

  it("builds an internet-only allow rule for a zone", () => {
    const c = { ...defaultChoices("IoT_zone"), to: { kind: "internet" as const } };
    const { fields, problems } = buildRule(rs, c, "RFC1918", name);
    expect(problems).toEqual([]);
    expect(fields).toMatchObject({
      action: "pass",
      interface: "IoT_zone",
      source_net: "opt1,opt2",
      destination_net: "RFC1918",
      destination_not: "1",
      protocol: "any",
      description: "Allow IoT_zone to the internet",
    });
  });

  it("uses presets for protocol and port", () => {
    const c = { ...defaultChoices("lan"), action: "reject" as const, to: { kind: "self" as const }, traffic: "dns" };
    const { fields } = buildRule(rs, c, null, name);
    expect(fields).toMatchObject({ source_net: "lan", destination_net: "(self)", protocol: "TCP/UDP", destination_port: "53" });
    expect(suggestDescription(c, name)).toBe("Block DNS from LAN to the firewall");
  });

  it("switches ping to ICMPv6 for IPv6 and drops ports for portless protocols", () => {
    const c = { ...defaultChoices("lan"), traffic: "ping", ipprotocol: "inet6" as const };
    expect(buildRule(rs, c, null).fields).toMatchObject({ protocol: "IPV6-ICMP", destination_port: "" });
    const custom = { ...defaultChoices("lan"), traffic: "custom", protocol: "GRE", port: "99" };
    expect(buildRule(rs, custom, null).fields.destination_port).toBe("");
  });

  it("reports missing pieces", () => {
    const c = { ...defaultChoices("lan"), to: { kind: "internet" as const } };
    expect(buildRule(rs, c, null).problems.length).toBe(1);
    const addr = { ...defaultChoices("lan"), to: { kind: "address" as const, value: " " } };
    expect(buildRule(rs, addr, null).problems.length).toBe(1);
  });

  it("describes the rule in a sentence", () => {
    const c = { ...defaultChoices(""), from: { kind: "any" as const }, to: { kind: "zone" as const, value: "opt1" }, traffic: "ssh" };
    expect(summary(c, name)).toBe("Allow IPv4 SSH from anywhere to IoT, on any interface (floating).");
    expect(suggestDescription(c, name)).toBe("Allow SSH to IoT");
  });
});

describe("grouped pickers", () => {
  const rs2: Ruleset = {
    ...rs,
    interfaces: [
      ...rs.interfaces,
      { value: "wan", label: "WAN", type: "interface" },
      { value: "opt3", label: "Mullvad_VLAN", type: "interface" },
      { value: "opt4", label: "Kids", type: "interface" },
      { value: "opt5", label: "WG_Home", type: "interface" },
      { value: "wireguard", label: "WireGuard (Group)", type: "group" },
    ],
    interfaceInfo: [
      { identifier: "opt4", device: "vlan0.40" },
      { identifier: "opt5", device: "wg0" },
    ],
    aliasItems: [...(rs.aliasItems ?? []), { name: "ssh_ports", type: "port", content: "22" }],
  };

  it("sorts interfaces into kinds", () => {
    const g = Object.fromEntries(groupedInterfaces(rs2).map((x) => [x.label, x.options.map((o) => o.label)]));
    expect(g).toEqual({
      Zones: ["IoT_zone"],
      Interfaces: ["Cams", "IoT", "LAN"],
      VLANs: ["Kids"],
      VPN: ["Mullvad_VLAN", "WG_Home", "WireGuard (Group)"],
      Internet: ["WAN"],
    });
  });

  it("groups addresses and leaves out port aliases", () => {
    const nets = {
      networks: { items: { any: "any", lan: "LAN net", lanip: "LAN address", opt4: "Kids net", opt5: "WG_Home net" } },
      aliases: { items: { RFC1918: "RFC1918", web: "web", ssh_ports: "ssh_ports" } },
    };
    const g = Object.fromEntries(groupedAddresses(rs2, nets).map((x) => [x.label, x.options.map((o) => o.value)]));
    expect(g).toEqual({
      "Interface networks": ["lan"],
      "VLAN networks": ["opt4"],
      "VPN networks": ["opt5"],
      "Firewall addresses": ["lanip"],
      "Host aliases": ["web"],
      "Network aliases": ["RFC1918"],
    });
  });
});

describe("routing and schedules", () => {
  it("sets the gateway only on allow rules, and the schedule on any", () => {
    const c = { ...defaultChoices("lan"), to: { kind: "internet" as const }, gateway: "Mullvad_GW", sched: "Nights" };
    expect(buildRule(rs, c, "RFC1918").fields).toMatchObject({ gateway: "Mullvad_GW", sched: "Nights" });
    expect(buildRule(rs, { ...c, action: "block" }, "RFC1918").fields).toMatchObject({ gateway: "", sched: "Nights" });
    expect(summary(c, name)).toBe(
      "Allow all IPv4 traffic from LAN to the internet, arriving on LAN, sent out through Mullvad_GW. Only during the Nights schedule.",
    );
  });
});
