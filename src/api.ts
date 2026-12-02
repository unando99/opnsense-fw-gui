import { invoke } from "@tauri-apps/api/core";

export interface Firewall {
  id: string;
  name: string;
  url: string;
  allowInsecureTls: boolean;
}

export interface FirewallInput {
  id?: string;
  name: string;
  url: string;
  allowInsecureTls: boolean;
  apiKey?: string;
  apiSecret?: string;
}

export interface ConnectionReport {
  ruleCount: number;
  aliasCount: number;
}

export interface AppError {
  kind: string;
  message: string;
}

export function errorMessage(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as AppError).message);
  return String(e);
}

export interface RawRuleset {
  rules: Record<string, unknown>[];
  interfaces: Record<string, { items?: { value: string; label: string; type: "floating" | "group" | "interface" | "any" }[] }>;
  groups: Record<string, unknown>[];
  categories: Record<string, unknown>[];
}

export interface ApplyReport {
  backup: string | null;
  applied: number;
  reachable: boolean;
}

/** `listNetworkSelectOptions`: `{ networks: {label, items: {value: label}}, aliases: {...} }`. */
export type NetworkOptions = Record<string, { label?: string; items?: Record<string, string> }>;

export const api = {
  applyChanges: (id: string, changes: import("./staging").Change[]) =>
    invoke<ApplyReport>("apply_changes", { id, changes }),
  undoApply: (id: string, backup: string) => invoke<void>("undo_apply", { id, backup }),
  networkOptions: (id: string) => invoke<NetworkOptions>("network_options", { id }),
  loadRuleset: (id: string) => invoke<RawRuleset>("load_ruleset", { id }),
  listFirewalls: () => invoke<Firewall[]>("list_firewalls"),
  saveFirewall: (input: FirewallInput) => invoke<Firewall>("save_firewall", { input }),
  removeFirewall: (id: string) => invoke<void>("remove_firewall", { id }),
  testFirewall: (id: string) => invoke<ConnectionReport>("test_firewall", { id }),
  testNewConnection: (args: { url: string; allowInsecureTls: boolean; apiKey?: string; apiSecret?: string }) =>
    invoke<ConnectionReport>("test_new_connection", args),
};

/** Parses the `apikey.txt` file OPNsense downloads when you create a key. */
export function parseApiKeyFile(text: string): { key?: string; secret?: string } {
  const out: { key?: string; secret?: string } = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*(key|secret)\s*=\s*(\S+)\s*$/i);
    if (m) out[m[1].toLowerCase() as "key" | "secret"] = m[2];
  }
  return out;
}
