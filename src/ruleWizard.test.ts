import { describe, expect, it } from "vitest";
import type { Ruleset } from "./rules";
import { buildRule, defaultChoices, privateAliases, suggestDescription, summary } from "./ruleWizard";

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
