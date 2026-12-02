import { describe, expect, it } from "vitest";
import { cell, fromApi, RESOURCES, rowEnabled, toApi } from "./resources";

describe("resource forms", () => {
  it("reads option maps, lists and nested fields", () => {
    const raw = {
      name: "Printers",
      type: { host: { value: "Host(s)", selected: 1 }, network: { value: "Network(s)", selected: 0 } },
      content: { "10.0.0.5": { value: "10.0.0.5", selected: 1 }, "10.0.0.6": { value: "10.0.0.6", selected: 1 } },
      enabled: "1",
    };
    const { values, options } = fromApi(RESOURCES.alias.fields, raw);
    expect(values.type).toBe("host");
    expect(values.content).toBe("10.0.0.5\n10.0.0.6");
    expect(options.type.map((o) => o.label)).toEqual(["Host(s)", "Network(s)"]);
  });

  it("writes nested NAT fields and inverts disabled", () => {
    const fields = RESOURCES.portForward.fields;
    const { values } = fromApi(fields, { disabled: "0", destination: { port: "443" }, target: "192.168.1.20" });
    expect(values.disabled).toBe("1"); // shown as Enabled
    const body = toApi(fields, { ...values, disabled: "0" });
    expect(body.disabled).toBe("1");
    expect((body.destination as Record<string, string>).port).toBe("443");
    expect(body.target).toBe("192.168.1.20");
  });

  it("normalizes alias content lines", () => {
    const body = toApi(RESOURCES.alias.fields, { name: "x", type: "host", content: " a \n\nb\r\n", enabled: "1" });
    expect(body.content).toBe("a\nb");
  });

  it("reads display values and enabled state from rows", () => {
    expect(cell({ interface: "wan", "%interface": "WAN" }, "interface")).toBe("WAN");
    expect(cell({ source: { network: "lan" } }, "source.network")).toBe("lan");
    expect(rowEnabled(RESOURCES.portForward, { disabled: "1" })).toBe(false);
    expect(rowEnabled(RESOURCES.alias, { enabled: "0" })).toBe(false);
    expect(RESOURCES.alias.isBuiltin!({ name: "bogons", type: "External (advanced)" })).toBe(true);
  });
});
