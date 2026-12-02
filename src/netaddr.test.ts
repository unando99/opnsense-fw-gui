import { describe, expect, it } from "vitest";
import { aliasResolver, contains, coverage, interfaceSubnets, parseCidr } from "./netaddr";
import { buildMatrix, cellKey } from "./matrix";
import { normalizeRuleset } from "./rules";

describe("netaddr", () => {
  it("parses and compares v4 and v6 networks", () => {
    expect(contains(parseCidr("192.168.0.0/16")!, parseCidr("192.168.30.1/24")!)).toBe(true);
    expect(contains(parseCidr("192.168.30.0/24")!, parseCidr("192.168.0.0/16")!)).toBe(false);
    expect(contains(parseCidr("fd00::/8")!, parseCidr("fd12:3456::/64")!)).toBe(true);
    expect(parseCidr("nas.lan")).toBeNull();
    expect(parseCidr("::ffff:10.0.0.1")!.v6).toBe(true);
  });

  it("resolves nested and built-in aliases", () => {
    const subnets = interfaceSubnets([
      { identifier: "opt1", addr4: "192.168.30.1/24", addr6: "fe80::1/64" },
      { identifier: "opt2", ipv4: [{ ipaddr: "192.168.40.1", subnetbits: 24 }] },
    ]);
    expect(subnets.get("opt1")).toHaveLength(1); // link-local ignored
    const resolve = aliasResolver(
      [
        { name: "IOT_NET", type: "Network(s)", content: "192.168.30.0/24" },
        { name: "ALL", type: "Network group", content: "IOT_NET\n__opt2_network" },
        { name: "web", type: "URL Table (IPs)", content: "https://example.com/list" },
      ],
      subnets,
    );
    expect(coverage(resolve("ALL")!, subnets.get("opt2")!)).toBe("all");
    expect(resolve("web")!.complete).toBe(false);
  });
});

describe("matrix with aliases", () => {
  const rs = normalizeRuleset({
    rules: [
      {
        uuid: "00000000-0000-4000-8000-000000000001",
        action: "pass",
        interface: "opt3",
        destination_net: "IOT_NET",
        alias_meta_destination_net: [{ value: "IOT_NET", "%value": "IOT_NET", isAlias: true }],
        description: "Allow to IOT",
      },
    ],
    interfaces: {
      interfaces: {
        items: [
          { value: "opt1", label: "IOT", type: "interface" },
          { value: "opt2", label: "Guest", type: "interface" },
          { value: "opt3", label: "Unsecure", type: "interface" },
        ],
      },
    },
    groups: [],
    categories: [],
    aliasItems: [{ name: "IOT_NET", type: "Network(s)", content: "192.168.30.0/24" }],
    interfaceInfo: [
      { identifier: "opt1", addr4: "192.168.30.1/24" },
      { identifier: "opt2", addr4: "192.168.40.1/24" },
      { identifier: "opt3", addr4: "192.168.50.1/24" },
    ],
  });

  it("shows Allow where an alias covers the zone, and leaves other zones alone", () => {
    const m = buildMatrix(rs);
    const iot = m.cells.get(cellKey("opt3", "opt1"))!;
    expect(iot.verdict).toBe("allow");
    expect(iot.exceptions).toHaveLength(0);
    const guest = m.cells.get(cellKey("opt3", "opt2"))!;
    expect(guest.verdict).toBe("block");
    expect(guest.ruleKeys).toHaveLength(0);
  });
});
