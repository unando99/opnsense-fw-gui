import { describe, expect, it } from "vitest";
import { exportRulesCsv, parseCsv, planImport } from "./csvRules";
import { buildExportFiles, exportZip, rulesCsvFromZip } from "./exportBundle";
import { formatCidr, parseCidr } from "./netaddr";
import { normalizeRuleset } from "./rules";
import { crc32, createZip, readZip } from "./zip";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const aliasRows = [
  { uuid: U(10), name: "LAN_NETS", type: "network", content: "192.168.1.0/24\n10.10.0.0/16", description: "Trusted", enabled: "1" },
  { uuid: U(11), name: "NAS", type: "host", content: "nas.lan", description: "", enabled: "0" },
];
const rs = normalizeRuleset({
  rules: [
    { uuid: U(1), action: "pass", interface: "lan", sequence: "100", description: "LAN to anywhere", enabled: "1" },
    {
      uuid: U(2),
      action: "block",
      interface: "opt1",
      sequence: "200",
      description: "IoT to LAN",
      enabled: "1",
      destination_net: "LAN_NETS",
      alias_meta_destination_net: [{ value: "LAN_NETS", "%value": "LAN_NETS", isAlias: true }],
    },
    { action: "pass", interface: "lan", legacy: true, description: "Anti-lockout rule" },
  ],
  interfaces: {
    interfaces: {
      items: [
        { value: "lan", label: "LAN", type: "interface" },
        { value: "opt1", label: "IoT", type: "interface" },
        { value: "wan", label: "WAN", type: "interface" },
      ],
    },
  },
  groups: [],
  categories: [],
  aliasItems: aliasRows,
  interfaceInfo: [
    { identifier: "lan", addr4: "192.168.1.1/24" },
    { identifier: "opt1", addr4: "192.168.30.1/24" },
  ],
});

const groupRows = [{ uuid: U(20), ifname: "Trusted", members: "lan,opt1", descr: "Home", sequence: "0", nogroup: "0" }];
const forwardRows = [
  {
    uuid: U(30),
    disabled: "0",
    descr: "Web server",
    interface: "wan",
    protocol: "tcp",
    "destination.network": "wanip",
    "destination.port": "443",
    target: "192.168.1.20",
    "local-port": "443",
  },
];

const files = () =>
  buildExportFiles({
    firewallName: "home fw",
    ruleset: rs,
    pendingChanges: 2,
    resources: { alias: aliasRows, group: groupRows, portForward: forwardRows, outbound: [] },
    failed: { oneToOne: "Forbidden" },
    when: new Date("2026-12-09T10:00:00Z"),
  });
const table = (name: string) => {
  const f = files().find((x) => x.name === name);
  if (!f) throw new Error(`no ${name}`);
  const [h, ...rows] = parseCsv(f.contents);
  return rows.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])));
};

describe("export bundle", () => {
  it("has a file per section and explains what's missing", () => {
    const names = files().map((f) => f.name);
    expect(names).toEqual([
      "README.txt",
      "rules.csv",
      "automatic-rules.csv",
      "zone-matrix.csv",
      "interfaces.csv",
      "aliases.csv",
      "zones.csv",
      "nat-port-forward.csv",
      "nat-outbound.csv",
    ]);
    const readme = files()[0].contents;
    expect(readme).toContain("2 staged changes");
    expect(readme).toContain("One-to-one: Forbidden");
  });

  it("keeps rules.csv identical to the rules-only export", () => {
    expect(files().find((f) => f.name === "rules.csv")!.contents).toBe(exportRulesCsv(rs.rules));
  });

  it("lists automatic rules separately", () => {
    const auto = table("automatic-rules.csv");
    expect(auto).toHaveLength(1);
    expect(auto[0].description).toBe("Anti-lockout rule");
  });

  it("resolves aliases and shows where they're used", () => {
    const [lan, nas] = table("aliases.csv");
    expect(lan.content).toBe("192.168.1.0/24, 10.10.0.0/16");
    expect(lan.resolves_to).toBe("192.168.1.0/24 10.10.0.0/16");
    expect(lan.used_by_rules).toBe("#2");
    expect(nas.enabled).toBe("0");
  });

  it("names zone members and their networks", () => {
    const [z] = table("zones.csv");
    expect(z.ifname).toBe("Trusted");
    expect(z.members).toBe("lan,opt1");
    expect(z.members_names).toBe("LAN, IoT");
    expect(z.networks).toBe("192.168.1.0/24 192.168.30.0/24");
  });

  it("writes NAT with an enabled column instead of OPNsense's disabled flag", () => {
    const [pf] = table("nat-port-forward.csv");
    expect(pf.position).toBe("1");
    expect(pf.enabled).toBe("1");
    expect(pf.disabled).toBeUndefined();
    expect(pf.interface_names).toBe("WAN");
    expect(pf["destination.port"]).toBe("443");
    expect(pf.target).toBe("192.168.1.20");
  });

  it("summarises the zone matrix", () => {
    const m = table("zone-matrix.csv");
    const iotToLan = m.find((r) => r.from_zone === "IoT" && r.to_zone === "LAN")!;
    expect(iotToLan.verdict).toBe("block");
    expect(iotToLan.decided_by).toContain("IoT to LAN");
  });

  it("round-trips through the ZIP into Import", async () => {
    const zip = exportZip(files());
    const csv = await rulesCsvFromZip(zip);
    expect(planImport(csv, rs.rules).items).toEqual([]);
  });
});

describe("zip", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("writes a valid archive that reads back", async () => {
    const data = new TextEncoder().encode("x,y\r\n1,é\r\n");
    const zip = createZip([{ name: "a.csv", data }]);
    expect([...zip.subarray(0, 4)]).toEqual([0x50, 0x4b, 3, 4]);
    const [entry] = await readZip(zip);
    expect(entry.name).toBe("a.csv");
    expect(new TextDecoder().decode(entry.data)).toBe("x,y\r\n1,é\r\n");
  });

  it("reads deflated entries", async () => {
    // Build a one-entry archive by hand with method 8.
    const text = new TextEncoder().encode("uuid,action\r\n");
    const stored = createZip([{ name: "rules.csv", data: text }]);
    const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    const packed = new Uint8Array(await new Response(stream).arrayBuffer());
    const name = new TextEncoder().encode("rules.csv");
    const local = stored.slice(0, 30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint16(8, 8, true);
    lv.setUint32(18, packed.length, true);
    const centralStart = 30 + name.length + text.length;
    const central = stored.slice(centralStart, centralStart + 46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint16(10, 8, true);
    cv.setUint32(20, packed.length, true);
    const end = stored.slice(stored.length - 22);
    const ev = new DataView(end.buffer);
    ev.setUint32(16, local.length + packed.length, true);
    const zip = new Uint8Array([...local, ...packed, ...central, ...end]);
    const [entry] = await readZip(zip);
    expect(new TextDecoder().decode(entry.data)).toBe("uuid,action\r\n");
  });
});

describe("formatCidr", () => {
  it("writes v4 and compressed v6", () => {
    expect(formatCidr(parseCidr("10.0.20.0/24")!)).toBe("10.0.20.0/24");
    expect(formatCidr(parseCidr("10.0.0.5")!)).toBe("10.0.0.5");
    expect(formatCidr(parseCidr("fd00:0:0:1::/64")!)).toBe("fd00:0:0:1::/64");
    expect(formatCidr(parseCidr("2001:db8::1")!)).toBe("2001:db8::1");
  });
});
