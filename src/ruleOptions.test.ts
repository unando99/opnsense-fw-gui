import { describe, expect, it } from "vitest";
import { parseRuleOptions } from "./ruleOptions";

describe("rule options", () => {
  it("reads gateways and schedules from getRule", () => {
    const opts = parseRuleOptions({
      rule: {
        gateway: { "": { value: "default", selected: 1 }, WAN_DHCP: { value: "WAN_DHCP - 203.0.113.1", selected: 0 }, Mullvad: { value: "Mullvad", selected: 0 } },
        sched: { "": { value: "none", selected: 1 }, KidsBedtime: { value: "KidsBedtime", selected: 0 } },
      },
    });
    expect(opts.gateways).toEqual([
      { value: "WAN_DHCP", label: "WAN_DHCP - 203.0.113.1" },
      { value: "Mullvad", label: "Mullvad" },
    ]);
    expect(opts.schedules).toEqual([{ value: "KidsBedtime", label: "KidsBedtime" }]);
  });

  it("copes with a missing template", () => {
    expect(parseRuleOptions(null)).toEqual({ gateways: [], schedules: [] });
  });
});
