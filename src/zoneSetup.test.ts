import { describe, expect, it } from "vitest";
import { normalizeRuleset } from "./rules";
import { sharedRules, suggestZones, suggestsZoneSetup, zoneNameProblem } from "./zoneSetup";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const r = (n: number, iface: string, extra: Record<string, string>) => ({
  uuid: U(n),
  interface: iface,
  sequence: String(n * 100),
  action: "pass",
  enabled: "1",
  ...extra,
});
const rs = normalizeRuleset({
  rules: [
    r(1, "opt1", { action: "block", source_net: "opt1", destination_net: "rfc1918", description: "IoT1 no private" }),
    r(2, "opt1", { source_net: "opt1", destination_net: "any", description: "IoT1 to internet" }),
    r(3, "opt2", { action: "block", source_net: "opt2", destination_net: "rfc1918", description: "IoT2 no private" }),
    r(4, "opt2", { source_net: "opt2", destination_net: "any", description: "IoT2 to internet" }),
    r(5, "opt2", { destination_net: "opt2ip", destination_port: "53", description: "extra" }),
    r(6, "lan", { source_net: "lan", destination_net: "any", description: "LAN out" }),
  ],
  interfaces: {
    interfaces: {
      items: [
        { value: "lan", label: "LAN", type: "interface" },
        { value: "opt1", label: "IoT_Cams", type: "interface" },
        { value: "opt2", label: "IoT_Plugs", type: "interface" },
        { value: "opt3", label: "IoT_Spare", type: "interface" },
        { value: "wan", label: "WAN", type: "interface" },
      ],
    },
  },
  groups: [],
  categories: [],
});

describe("zone setup", () => {
  it("detects ungrouped interfaces with rules", () => {
    expect(suggestsZoneSetup(rs)).toBe(true);
  });

  it("groups interfaces by matching rules, then by name", () => {
    // opt2 has an extra rule, so the IoT interfaces are grouped by name instead.
    expect(suggestZones(rs, ["IoT"])).toEqual([{ id: "z1", name: "IoT_b", members: ["opt1", "opt2", "opt3"] }]);
  });

  it("finds the common prefix and generalises own networks", () => {
    const shared = sharedRules(rs, { id: "z", name: "IoT", members: ["opt1", "opt2"] });
    expect(shared).toHaveLength(2);
    expect(shared[0].fields).toMatchObject({ interface: "IoT", action: "block", source_net: "any", destination_net: "rfc1918" });
    expect(shared[0].looser).toMatch(/source becomes any/);
    expect(shared[0].replaces).toEqual([U(1), U(3)]);
    expect(shared[1].description).toBe("to internet");
  });

  it("checks zone names like OPNsense does", () => {
    expect(zoneNameProblem("IoT", [])).toBeNull();
    expect(zoneNameProblem("VLAN20", [])).toMatch(/digit/);
    expect(zoneNameProblem("a b", [])).toMatch(/letters/);
    expect(zoneNameProblem("lan", ["LAN"])).toMatch(/already/);
  });
});
