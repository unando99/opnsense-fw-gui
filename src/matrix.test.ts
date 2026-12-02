import { describe, expect, it } from "vitest";
import { buildMatrix, cellKey, describeCell, FIREWALL_ZONE, lostFirewallAccess } from "./matrix";
import { normalizeRuleset } from "./rules";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const iface = (value: string, label: string) => ({ value, label, type: "interface" as const });

const rs = normalizeRuleset({
  rules: [
    // LAN: allow DNS to the firewall, then allow everything.
    { uuid: U(1), action: "pass", interface: "lan", protocol: "UDP", destination_net: "lanip", destination_port: "53" },
    { uuid: U(2), action: "pass", interface: "lan", protocol: "any", source_net: "lan", destination_net: "any" },
    // IoT: block private nets (alias), allow web to a host, then allow all.
    { uuid: U(3), action: "block", interface: "opt1", protocol: "any", source_net: "opt1", destination_net: "rfc1918",
      alias_meta_destination_net: [{ value: "rfc1918", isAlias: true }] },
    { uuid: U(4), action: "pass", interface: "opt1", protocol: "any", source_net: "opt1", destination_net: "any" },
    // Guest: block to LAN, allow to the firewall itself.
    { uuid: U(5), action: "block", interface: "opt2", protocol: "any", destination_net: "lan" },
    { uuid: U(6), action: "pass", interface: "opt2", protocol: "any", destination_net: "(self)" },
    // Disabled rule is ignored.
    { uuid: U(7), enabled: "0", action: "pass", interface: "wan", protocol: "any" },
  ],
  interfaces: {
    interfaces: { items: [iface("lan", "LAN"), iface("opt1", "IOT"), iface("opt2", "GUEST"), iface("wan", "WAN")] },
  },
  groups: [],
  categories: [],
});
const m = buildMatrix(rs);
const cell = (a: string, b: string) => m.cells.get(cellKey(a, b))!;

describe("buildMatrix", () => {
  it("builds zones and skips a single interface talking to itself", () => {
    expect(m.sources.map((z) => z.label)).toEqual(["LAN", "IOT", "GUEST", "WAN"]);
    expect(m.destinations[m.destinations.length - 1].id).toBe(FIREWALL_ZONE);
    expect(m.cells.has(cellKey("lan", "lan"))).toBe(false);
  });

  it("decides a cell by the first rule covering all traffic", () => {
    const c = cell("lan", "opt1");
    expect(c.verdict).toBe("allow");
    expect(c.decidingRule?.uuid).toBe(U(2));
    expect(c.exceptions).toEqual([]);
  });

  it("lists narrower earlier rules as exceptions", () => {
    const c = cell("lan", FIREWALL_ZONE);
    expect(c.verdict).toBe("allow");
    expect(c.exceptions.map((r) => r.uuid)).toEqual([U(1)]);
    const iot = cell("opt1", "lan");
    expect(iot.verdict).toBe("allow");
    expect(iot.exceptions.map((r) => r.uuid)).toEqual([U(3)]);
    expect(describeCell(iot)).toMatchObject({ tone: "allow", contrary: true });
  });

  it("applies whole-zone blocks and the firewall zone", () => {
    expect(cell("opt2", "lan").verdict).toBe("block");
    expect(cell("opt2", "lan").isDefault).toBe(false);
    expect(cell("opt2", FIREWALL_ZONE).verdict).toBe("allow");
  });

  it("falls back to the default block", () => {
    const c = cell("wan", "lan");
    expect(c.verdict).toBe("block");
    expect(c.isDefault).toBe(true);
    expect(describeCell(c)).toEqual({ label: "Block", detail: "default", tone: "block", contrary: false });
  });

  it("treats interface groups as zones", () => {
    const grouped = buildMatrix({
      ...rs,
      groups: [{ name: "trusted", members: ["lan", "opt1"] }],
      interfaces: [...rs.interfaces, { value: "trusted", label: "Trusted", type: "group" }],
    });
    expect(grouped.sources.map((z) => z.label)).toEqual(["Trusted", "GUEST", "WAN"]);
    // Both members allow all traffic out, so the group does too.
    const out = grouped.cells.get(cellKey("trusted", "wan"))!;
    expect(out.verdict).toBe("allow");
    expect(out.exceptions.map((r) => r.uuid)).toEqual([U(3)]);
    // Both members' allow-all rules also cover the firewall.
    expect(grouped.cells.get(cellKey("trusted", FIREWALL_ZONE))!.verdict).toBe("allow");
    const lanOnlyBlock = buildMatrix({
      ...rs,
      rules: rs.rules.filter((r) => r.uuid !== U(4)),
      groups: [{ name: "trusted", members: ["lan", "opt1"] }],
      interfaces: [...rs.interfaces, { value: "trusted", label: "Trusted", type: "group" }],
    });
    expect(lanOnlyBlock.cells.get(cellKey("trusted", "wan"))!.verdict).toBe("mixed");
  });
});

describe("lostFirewallAccess", () => {
  it("flags zones that lose access to the firewall", () => {
    const blocked = {
      ...rs,
      rules: [
        { ...rs.rules[0] },
        ...normalizeRuleset({
          rules: [{ uuid: U(9), action: "block", interface: "opt2", protocol: "any", destination_net: "(self)" }],
          interfaces: {},
          groups: [],
          categories: [],
        }).rules,
        ...rs.rules.slice(1),
      ],
    };
    expect(lostFirewallAccess(rs, blocked).map((z) => z.id)).toEqual(["opt2"]);
    expect(lostFirewallAccess(rs, rs)).toEqual([]);
  });
});

describe("internet and automatic rules", () => {
  it("counts 'not private networks' as full internet access, and ignores automatic rules", () => {
    const set = normalizeRuleset({
      rules: [
        { action: "block", interface: "", legacy: true, quick: "0", description: "Default deny" },
        { action: "pass", interface: "lan", legacy: true, destination_net: "(self)", destination_port: "443", description: "Anti-lockout" },
        { uuid: U(1), action: "pass", interface: "opt2", protocol: "any", destination_net: "rfc1918", destination_not: "1",
          alias_meta_destination_net: [{ value: "rfc1918", isAlias: true }] },
      ],
      interfaces: { interfaces: { items: [iface("lan", "LAN"), iface("opt2", "GUEST"), iface("wan", "WAN")] } },
      groups: [],
      categories: [],
    });
    const mx = buildMatrix(set);
    const toWan = mx.cells.get(cellKey("opt2", "wan"))!;
    expect(toWan.verdict).toBe("allow");
    expect(toWan.exceptions).toEqual([]);
    const toLan = mx.cells.get(cellKey("opt2", "lan"))!;
    expect(toLan.verdict).toBe("block");
    expect(toLan.isDefault).toBe(true);
    expect(mx.cells.get(cellKey("lan", FIREWALL_ZONE))!.exceptions).toEqual([]);
  });
});
