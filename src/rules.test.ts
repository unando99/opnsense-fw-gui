import { describe, expect, it } from "vitest";
import { defaultFilter, filterRules, normalizeRuleset, friendlyInterfaceLabel } from "./rules";

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const ruleset = normalizeRuleset({
  rules: [
    { uuid: U(1), enabled: "1", action: "pass", interface: "lan", "%interface": "LAN", ipprotocol: "inet",
      protocol: "TCP", source_net: "lan", destination_net: "webservers", destination_port: "443",
      alias_meta_destination_net: [{ value: "webservers", "%value": "webservers", isAlias: true }],
      description: "LAN to web", categories: "c1",
      category_colors: [{ name: "Web", color: "#00aa00", uuid: "c1" }] },
    { uuid: U(2), enabled: "0", action: "block", interface: "opt1", ipprotocol: "inet6", protocol: "any",
      description: "Block DMZ v6" },
    { uuid: U(3), enabled: "1", action: "reject", interface: "", protocol: "UDP", description: "Floating reject" },
    { uuid: U(4), enabled: "1", action: "pass", interface: "lan,opt1", interfacenot: "1", description: "Not LAN/DMZ" },
    { uuid: U(5), enabled: "1", action: "pass", interface: "trusted", description: "Group rule" },
    { enabled: "1", action: "pass", interface: "lan", legacy: true, description: "Anti-lockout" },
  ],
  interfaces: { interfaces: { items: [{ value: "lan", label: "LAN", type: "interface" }] } },
  groups: [{ ifname: "trusted", members: "lan,opt2" }],
  categories: [{ name: "Web" }],
});

const ids = (f: Partial<typeof defaultFilter>) =>
  filterRules(ruleset, { ...defaultFilter, ...f }).map((r) => r.description);

describe("normalizeRuleset", () => {
  it("normalizes fields and marks automatic rules read-only", () => {
    const [first] = ruleset.rules;
    expect(first.interfaceLabels).toEqual(["LAN"]);
    expect(first.destination.aliases).toEqual(["webservers"]);
    expect(ruleset.rules[5].readOnly).toBe(true);
    expect(ruleset.rules[5].key).toBe("auto-5");
    expect(ruleset.aliases).toEqual(["webservers"]);
  });
});

describe("filterRules", () => {
  it("shows interface, floating and group rules for an interface", () => {
    expect(ids({ scope: "lan" })).toEqual(["LAN to web", "Floating reject", "Group rule", "Anti-lockout"]);
  });

  it("shows inverted rules only for interfaces they don't exclude", () => {
    expect(ids({ scope: "opt2" })).toContain("Not LAN/DMZ");
    expect(ids({ scope: "opt1" })).not.toContain("Not LAN/DMZ");
  });

  it("filters floating rules", () => {
    expect(ids({ scope: "__floating" })).toEqual(["Floating reject", "Not LAN/DMZ"]);
  });

  it("filters by action, ip version, protocol, category, alias and text", () => {
    expect(ids({ actions: ["block", "reject"] })).toEqual(["Block DMZ v6", "Floating reject"]);
    expect(ids({ ipVersion: "inet6" })).toEqual(["Block DMZ v6"]);
    expect(ids({ protocol: "udp" })).toEqual(["Floating reject"]);
    expect(ids({ category: "Web" })).toEqual(["LAN to web"]);
    expect(ids({ alias: "webservers" })).toEqual(["LAN to web"]);
    expect(ids({ search: "web 443" })).toEqual(["LAN to web"]);
  });

  it("can hide disabled and automatic rules", () => {
    expect(ids({ showDisabled: false })).not.toContain("Block DMZ v6");
    expect(ids({ showAutomatic: false })).not.toContain("Anti-lockout");
  });
});

describe("friendlyInterfaceLabel", () => {
  it("renames built-in devices by value or by their default label", () => {
    expect(friendlyInterfaceLabel("enc0", "ENC0")).toBe("IPsec");
    expect(friendlyInterfaceLabel("opt7", "ENC0")).toBe("IPsec");
    expect(friendlyInterfaceLabel("opt8", "OPENVPN")).toBe("OpenVPN");
    expect(friendlyInterfaceLabel("opt1", "LAN")).toBe("LAN");
    expect(friendlyInterfaceLabel("enc0", "My Tunnels")).toBe("My Tunnels");
  });
});
