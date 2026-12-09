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
  aliasItems?: Record<string, unknown>[];
  interfaceInfo?: Record<string, unknown>[];
}

/** One entry of the firewall's configuration history. */
export interface Backup {
  id: string;
  time: string;
  time_iso?: string;
  description: string;
  username: string;
  filesize: number;
}

export interface ApplyReport {
  backup: string | null;
  applied: number;
  reachable: boolean;
}

/** `listNetworkSelectOptions`: `{ networks: {label, items: {value: label}}, aliases: {...} }`. */
export type NetworkOptions = Record<string, { label?: string; items?: Record<string, string> }>;

type ResourceKind = import("./resources").ResourceKind;

export const api = {
  saveTextFile: (defaultName: string, contents: string) =>
    invoke<string | null>("save_text_file", { defaultName, contents }),
  /** Tauri arguments travel as JSON, so the bytes go as a plain number array. */
  saveBinaryFile: (defaultName: string, contents: Uint8Array) =>
    invoke<string | null>("save_binary_file", { defaultName, contents: Array.from(contents) }),
  /** `bytes` is set (and `contents` empty) when the file is a ZIP. */
  openTextFile: () => invoke<{ name: string; contents: string; bytes?: number[] | null } | null>("open_text_file"),
  resourceSearch: (id: string, resource: ResourceKind) =>
    invoke<Record<string, unknown>[]>("resource_search", { id, resource }),
  resourceGet: (id: string, resource: ResourceKind, uuid: string | null) =>
    invoke<Record<string, unknown>>("resource_get", { id, resource, uuid }),
  resourceSave: (id: string, resource: ResourceKind, uuid: string | null, fields: Record<string, unknown>) =>
    invoke<string>("resource_save", { id, resource, uuid, fields }),
  resourceDelete: (id: string, resource: ResourceKind, uuid: string) => invoke<void>("resource_delete", { id, resource, uuid }),
  resourceToggle: (id: string, resource: ResourceKind, uuid: string, enabled: boolean) =>
    invoke<void>("resource_toggle", { id, resource, uuid, enabled }),
  resourceMove: (id: string, resource: ResourceKind, uuid: string, before: string) =>
    invoke<void>("resource_move", { id, resource, uuid, before }),
  resourceApply: (id: string, resource: ResourceKind) => invoke<void>("resource_apply", { id, resource }),
  configCheckpoint: (id: string) => invoke<string | null>("config_checkpoint", { id }),
  resourceRevert: (id: string, resource: ResourceKind, backup: string) =>
    invoke<void>("resource_revert", { id, resource, backup }),
  applyChanges: (id: string, changes: import("./staging").Change[]) =>
    invoke<ApplyReport>("apply_changes", { id, changes }),
  undoApply: (id: string, backup: string) => invoke<void>("undo_apply", { id, backup }),
  networkOptions: (id: string) => invoke<NetworkOptions>("network_options", { id }),
  latestRelease: () => invoke<{ version: string; url: string }>("latest_release"),
  ruleTemplate: (id: string) => invoke<Record<string, unknown>>("rule_template", { id }),
  backupList: (id: string) => invoke<{ items?: Backup[] }>("backup_list", { id }),
  backupDownload: (id: string, backup: string) => invoke<string>("backup_download", { id, backup }),
  backupDiff: (id: string, newer: string, older: string) => invoke<string[]>("backup_diff", { id, newer, older }),
  backupDelete: (id: string, backup: string) => invoke<void>("backup_delete", { id, backup }),
  backupRestore: (id: string, backup: string) => invoke<void>("backup_restore", { id, backup }),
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
