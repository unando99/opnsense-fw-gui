/**
 * Subnets for the zone matrix: parsing CIDRs, resolving alias contents, and
 * working out whether an address list covers a zone's networks.
 */

export interface Cidr {
  v6: boolean;
  /** Network address as a big integer. */
  net: bigint;
  bits: number;
}

function parseV4(s: string): bigint | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = (n << 8n) | BigInt(Number(p));
  }
  return n;
}

function parseV6(s: string): bigint | null {
  const addr = s.split("%")[0];
  if (!/^[0-9a-f:.]+$/i.test(addr) || !addr.includes(":")) return null;
  const [head, tail, extra] = addr.split("::");
  if (extra !== undefined) return null;
  const groups = (x: string) => (x ? x.split(":") : []);
  let h = groups(head);
  let t = tail === undefined ? [] : groups(tail);
  // Embedded IPv4 at the end, e.g. ::ffff:10.0.0.1
  const fix = (g: string[]) => {
    const last = g[g.length - 1];
    if (last && last.includes(".")) {
      const v4 = parseV4(last);
      if (v4 === null) return null;
      return [...g.slice(0, -1), (v4 >> 16n).toString(16), (v4 & 0xffffn).toString(16)];
    }
    return g;
  };
  if (tail === undefined) {
    const f = fix(h);
    if (!f) return null;
    h = f;
  } else {
    const f = fix(t);
    if (!f) return null;
    t = f;
  }
  const missing = 8 - h.length - t.length;
  if (tail === undefined ? missing !== 0 : missing < 0) return null;
  const all = [...h, ...new Array(Math.max(missing, 0)).fill("0"), ...t];
  let n = 0n;
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  return n;
}

/** Parses `10.0.0.0/24`, `10.0.0.5`, `fd00::/64` or `192.168.1.1/24` (host bits are masked off). */
export function parseCidr(input: string): Cidr | null {
  const s = input.trim();
  const [addr, len, more] = s.split("/");
  if (more !== undefined) return null;
  const v4 = parseV4(addr);
  const v6 = v4 === null ? parseV6(addr) : null;
  if (v4 === null && v6 === null) return null;
  const isV6 = v4 === null;
  const max = isV6 ? 128 : 32;
  const bits = len === undefined || len === "" ? max : Number(len);
  if (!Number.isInteger(bits) || bits < 0 || bits > max) return null;
  const value = (isV6 ? v6 : v4)!;
  const shift = BigInt(max - bits);
  return { v6: isV6, net: (value >> shift) << shift, bits };
}

/** True when `outer` contains all of `inner`. */
export function contains(outer: Cidr, inner: Cidr): boolean {
  if (outer.v6 !== inner.v6 || outer.bits > inner.bits) return false;
  const shift = BigInt((outer.v6 ? 128 : 32) - outer.bits);
  return inner.net >> shift === outer.net >> shift;
}

export const overlaps = (a: Cidr, b: Cidr) => contains(a, b) || contains(b, a);

/** Link-local and similar addresses that never identify a zone. */
function isScopeLocal(c: Cidr): boolean {
  if (c.v6) return c.net >> 118n === 0x3fan || c.net === 0n; // fe80::/10, ::
  return c.net >> 16n === 0xa9fen; // 169.254/16
}

/* ---------- interface subnets ---------- */

const CIDR_LIKE = /^[0-9a-f:.]+\/\d{1,3}$/i;

/** Interface id → its subnets, from `interfaces/overview/interfacesInfo` rows. */
export function interfaceSubnets(rows: Record<string, unknown>[]): Map<string, Cidr[]> {
  const out = new Map<string, Cidr[]>();
  for (const row of rows) {
    const id = String(row.identifier ?? row.if ?? "").trim();
    if (!id) continue;
    const found: string[] = [];
    const visit = (v: unknown, key = "") => {
      if (typeof v === "string") {
        for (const part of v.split(/[\s,]+/)) if (CIDR_LIKE.test(part)) found.push(part);
      } else if (Array.isArray(v)) v.forEach((x) => visit(x, key));
      else if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        // {ipaddr: "10.0.0.1", subnetbits: 24}
        if (typeof o.ipaddr === "string" && o.subnetbits !== undefined) found.push(`${o.ipaddr}/${o.subnetbits}`);
        for (const [k, x] of Object.entries(o)) if (k !== "ipaddr") visit(x, k);
      }
    };
    for (const key of ["addr4", "addr6", "ipv4", "ipv6", "config"]) visit(row[key], key);
    const nets = found
      .map(parseCidr)
      .filter((c): c is Cidr => !!c && !isScopeLocal(c) && c.bits < (c.v6 ? 128 : 32));
    const uniq = new Map(nets.map((c) => [`${c.v6}|${c.net}|${c.bits}`, c]));
    if (uniq.size) out.set(id, [...uniq.values()]);
  }
  return out;
}

/* ---------- aliases ---------- */

export interface Resolved {
  cidrs: Cidr[];
  /** False when some entries couldn't be resolved (hostnames, URL lists, GeoIP, ...). */
  complete: boolean;
}

const RESOLVABLE = /^(host|network|networkgroup)/i;

/**
 * Builds a resolver for alias names using the alias list and interface subnets.
 * Supports nested aliases and OPNsense's built-in `__<if>_network` aliases.
 */
export function aliasResolver(
  aliasRows: Record<string, unknown>[],
  subnets: Map<string, Cidr[]>,
): (name: string) => Resolved | null {
  const defs = new Map<string, { type: string; entries: string[]; enabled: boolean }>();
  for (const row of aliasRows) {
    const name = String(row.name ?? "");
    if (!name) continue;
    const entries = String(row.content ?? "")
      .split(/[\n,]+/)
      .map((e) => e.trim())
      .filter(Boolean);
    defs.set(name, { type: String(row["%type"] ?? row.type ?? ""), entries, enabled: String(row.enabled ?? "1") !== "0" });
  }
  const cache = new Map<string, Resolved | null>();
  const resolve = (name: string, seen: Set<string>): Resolved | null => {
    if (cache.has(name)) return cache.get(name)!;
    const builtin = /^__(.+)_network$/.exec(name);
    if (builtin) {
      const nets = subnets.get(builtin[1]);
      return nets ? { cidrs: nets, complete: true } : null;
    }
    const def = defs.get(name);
    if (!def || seen.has(name)) return null;
    let result: Resolved;
    if (!def.enabled) result = { cidrs: [], complete: true };
    else if (!RESOLVABLE.test(def.type)) result = { cidrs: [], complete: false };
    else {
      const cidrs: Cidr[] = [];
      let complete = true;
      for (const e of def.entries) {
        const c = parseCidr(e);
        if (c) {
          cidrs.push(c);
          continue;
        }
        const nested = resolve(e, new Set([...seen, name]));
        if (nested) {
          cidrs.push(...nested.cidrs);
          complete &&= nested.complete;
        } else complete = false; // hostname, range or unknown
      }
      result = { cidrs, complete };
    }
    cache.set(name, result);
    return result;
  };
  return (name: string) => resolve(name, new Set());
}

/**
 * How much of a zone's networks an address list covers. Only address families
 * the list mentions count, so an IPv4-only alias can fully cover a dual-stack zone.
 */
export function coverage(list: Resolved, zoneNets: Cidr[]): "all" | "some" | "none" | "unknown" {
  if (!zoneNets.length) return "unknown";
  const families = new Set(list.cidrs.map((c) => c.v6));
  const relevant = zoneNets.filter((z) => families.has(z.v6));
  if (!relevant.length) return list.complete ? "none" : "unknown";
  const covered = relevant.filter((z) => list.cidrs.some((c) => contains(c, z))).length;
  if (covered === relevant.length) return "all";
  const touched = relevant.some((z) => list.cidrs.some((c) => overlaps(c, z)));
  if (touched) return "some";
  return list.complete ? "none" : "unknown";
}

const PRIVATE = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "fc00::/7", "fe80::/10"].map(
  (c) => parseCidr(c)!,
);

/** True when every entry is a private or link-local range, i.e. never the internet. */
export const allPrivate = (list: Resolved) =>
  list.complete && list.cidrs.length > 0 && list.cidrs.every((c) => PRIVATE.some((p) => contains(p, c)));

/** Writes a network back as text, e.g. `10.0.20.0/24` or `fd00::/64`; single hosts drop the prefix length. */
export function formatCidr(c: Cidr): string {
  let addr: string;
  if (!c.v6) {
    addr = [24n, 16n, 8n, 0n].map((s) => String((c.net >> s) & 0xffn)).join(".");
  } else {
    const groups = Array.from({ length: 8 }, (_, i) => Number((c.net >> BigInt((7 - i) * 16)) & 0xffffn));
    // Collapse the longest run of two or more zero groups to "::".
    let best = -1;
    let bestLen = 1;
    for (let i = 0; i < 8; ) {
      if (groups[i] !== 0) {
        i++;
        continue;
      }
      let j = i;
      while (j < 8 && groups[j] === 0) j++;
      if (j - i > bestLen) {
        best = i;
        bestLen = j - i;
      }
      i = j;
    }
    const hex = groups.map((g) => g.toString(16));
    addr = best < 0 ? hex.join(":") : `${hex.slice(0, best).join(":")}::${hex.slice(best + bestLen).join(":")}`;
  }
  return c.bits === (c.v6 ? 128 : 32) ? addr : `${addr}/${c.bits}`;
}
