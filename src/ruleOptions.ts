/**
 * Choices for rule fields that come from the firewall itself: gateways (for
 * policy routing) and schedules. Read from `firewall/filter/getRule`, which
 * returns each list field as `{key: {value: label, selected: 0|1}}`.
 */
export interface Choice {
  value: string;
  label: string;
}

export interface RuleOptions {
  gateways: Choice[];
  schedules: Choice[];
}

export const NO_OPTIONS: RuleOptions = { gateways: [], schedules: [] };

function choices(field: unknown): Choice[] {
  if (!field || typeof field !== "object" || Array.isArray(field)) return [];
  return Object.entries(field as Record<string, unknown>)
    .filter(([k]) => k !== "")
    .map(([value, o]) => {
      const label = o && typeof o === "object" && "value" in o ? String((o as { value: unknown }).value) : String(o);
      return { value, label: label || value };
    });
}

export function parseRuleOptions(template: Record<string, unknown> | null): RuleOptions {
  const rule = (template?.rule ?? template) as Record<string, unknown> | undefined;
  if (!rule) return NO_OPTIONS;
  return { gateways: choices(rule.gateway), schedules: choices(rule.sched) };
}

/** A gateway's name without the address OPNsense appends, e.g. "WAN_DHCP - 192.0.2.1" → "WAN_DHCP". */
export const gatewayName = (opts: RuleOptions, value: string) =>
  opts.gateways.find((g) => g.value === value)?.label ?? value;
