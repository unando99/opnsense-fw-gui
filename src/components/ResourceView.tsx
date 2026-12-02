import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage, type Firewall, type NetworkOptions } from "../api";
import {
  fromApi,
  interfaceNames,
  matchesSearch,
  RESOURCES,
  rowEnabled,
  rowId,
  toApi,
  type FieldSpec,
  type FormValues,
  type Option,
  type ResourceConfig,
  type ResourceKind,
  type Row,
} from "../resources";
import { CloseIcon, CopyIcon, EditIcon, GripIcon, PlusIcon, RefreshIcon, SearchIcon, TrashIcon } from "./Icons";

/** Saved-but-not-applied edits, kept per list so switching tabs doesn't lose them. */
export interface PendingState {
  count: number;
  /** Configuration history entry from before the first edit. */
  backup: string | null;
  /** Set once applied, for the Undo banner. */
  applied?: boolean;
}

/** NAT lists all take effect through the same filter reload. */
export const pendingKey = (k: ResourceKind) => (k === "alias" || k === "group" ? k : "nat");

interface Props {
  firewall: Firewall;
  kind: ResourceKind;
  pending: PendingState | undefined;
  setPending: (p: PendingState | undefined) => void;
  /** Extra controls next to the title (the NAT sub-tabs). */
  headerExtra?: React.ReactNode;
}

type Editor = { mode: "new" | "edit" | "duplicate"; uuid: string | null } | null;

export function ResourceView({ firewall, kind, pending, setPending, headerExtra }: Props) {
  const cfg = RESOURCES[kind];
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [showBuiltin, setShowBuiltin] = useState(false);
  const [editor, setEditor] = useState<Editor>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [networks, setNetworks] = useState<NetworkOptions | null>(null);
  const [ifs, setIfs] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setRows(await api.resourceSearch(firewall.id, kind));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }, [firewall.id, kind]);

  useEffect(() => {
    setRows(null);
    setSearch("");
    setEditor(null);
    void load();
  }, [load]);

  useEffect(() => {
    api.resourceGet(firewall.id, kind, null).then((t) => setIfs(interfaceNames(t)), () => setIfs({}));
  }, [firewall.id, kind]);

  useEffect(() => {
    api.networkOptions(firewall.id).then(setNetworks, () => setNetworks(null));
  }, [firewall.id]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  /** Records a restore point before the first unapplied change. */
  const beforeChange = async () => {
    if (pending && !pending.applied) return pending;
    let backup: string | null = null;
    try {
      backup = await api.configCheckpoint(firewall.id);
    } catch {
      backup = null;
    }
    return { count: 0, backup };
  };

  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try {
      const base = await beforeChange();
      await what();
      setPending({ count: base.count + 1, backup: base.backup });
      await load();
      return true;
    } catch (e) {
      setNotice(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const apply = async () => {
    setBusy(true);
    try {
      await api.resourceApply(firewall.id, kind);
      setPending(pending ? { ...pending, applied: true } : undefined);
      try {
        await api.testFirewall(firewall.id);
      } catch {
        setNotice("Applied, but the firewall didn't answer the follow-up check.");
      }
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    if (!pending?.backup) return;
    setBusy(true);
    try {
      await api.resourceRevert(firewall.id, kind, pending.backup);
      setPending(undefined);
      setNotice("Restored the configuration from before these changes.");
      await load();
    } catch (e) {
      setNotice(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const visible = useMemo(
    () =>
      (rows ?? []).filter((r) => (showBuiltin || !cfg.isBuiltin?.(r)) && matchesSearch(cfg, r, search, ifs)),
    [rows, showBuiltin, search, cfg, ifs],
  );
  const builtinCount = useMemo(() => (rows ?? []).filter((r) => cfg.isBuiltin?.(r)).length, [rows, cfg]);
  const canDrag = cfg.movable && !search;

  /* Drag to reorder (NAT lists), saved straight away with moveRuleBefore. */
  const tbodyRef = useRef<HTMLTableSectionElement>(null);
  const [drag, setDrag] = useState<{ uuid: string; before: string | null; over: string | null } | null>(null);
  const targetFor = (clientY: number) => {
    const trs = Array.from(tbodyRef.current?.querySelectorAll<HTMLTableRowElement>("tr[data-uuid]") ?? []);
    for (let i = 0; i < trs.length; i++) {
      const rect = trs[i].getBoundingClientRect();
      if (clientY < rect.bottom) {
        const after = clientY > rect.top + rect.height / 2;
        const target = after ? trs[i + 1] : trs[i];
        return { over: trs[i].dataset.uuid!, before: target?.dataset.uuid ?? null, after };
      }
    }
    return { over: trs[trs.length - 1]?.dataset.uuid ?? null, before: null, after: true };
  };
  const startDrag = (e: React.PointerEvent, uuid: string) => {
    e.preventDefault();
    setDrag({ uuid, before: null, over: null });
    const move = (ev: PointerEvent) => {
      const t = targetFor(ev.clientY);
      setDrag({ uuid, before: t.before, over: t.over });
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const t = targetFor(ev.clientY);
      setDrag(null);
      if (t.before === uuid || t.over === uuid) return;
      if (!t.before) {
        setNotice("Drop above a rule. To move a rule to the end, drag the last rule above it.");
        return;
      }
      void run(() => api.resourceMove(firewall.id, kind, uuid, t.before!));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const showApplied = pending?.applied;
  const showPending = pending && !pending.applied && pending.count > 0;

  return (
    <div className="card rules-card resource-card">
      <div className="card-head">
        {headerExtra || <h3>{cfg.title}</h3>}
        <span className="hint">
          {rows ? `${visible.length} of ${rows.length}` : busy ? "Loading…" : ""}
        </span>
        <span className="spacer" />
        {builtinCount > 0 && (
          <label className="toggle">
            <input type="checkbox" checked={showBuiltin} onChange={(e) => setShowBuiltin(e.target.checked)} />
            Show built-in
          </label>
        )}
        <button className="icon-btn" onClick={() => void load()} disabled={busy} title="Reload" aria-label="Reload">
          <RefreshIcon />
        </button>
        <button className="btn primary small" onClick={() => setEditor({ mode: "new", uuid: null })}>
          <PlusIcon /> Add {cfg.noun}
        </button>
      </div>
      <p className="blurb">{cfg.blurb}</p>
      <div className="toolbar">
        <label className="search">
          <SearchIcon />
          <input placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        {cfg.movable && search && <span className="hint">Clear the search to drag rules into a new order.</span>}
      </div>
      {error && <p className="error pad">{error}</p>}

      <div className="grid-wrap">
        <table className="grid">
          <thead>
            <tr>
              {cfg.movable && <th className="grip-col" aria-label="Reorder" />}
              {cfg.movable && <th className="num">#</th>}
              {cfg.columns.map((c) => (
                <th key={c.label}>{c.label}</th>
              ))}
              <th className="actions-col" aria-label="Actions" />
            </tr>
          </thead>
          <tbody ref={tbodyRef} className={drag ? "dragging" : undefined}>
            {visible.map((r, i) => {
              const uuid = rowId(r);
              const builtin = cfg.isBuiltin?.(r) ?? false;
              const enabled = rowEnabled(cfg, r);
              const editable = !!uuid && !builtin;
              const cls = [
                !enabled && "disabled",
                builtin && "automatic",
                drag?.uuid === uuid && "dragging-row",
                drag && uuid && drag.before === uuid && drag.uuid !== uuid && "drop-before",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <tr
                  key={uuid ?? `row-${i}`}
                  data-uuid={uuid ?? undefined}
                  className={cls}
                  onDoubleClick={editable ? () => setEditor({ mode: "edit", uuid }) : undefined}
                >
                  {cfg.movable && (
                    <td className="grip-col">
                      {editable && canDrag && (
                        <span className="grip" onPointerDown={(e) => startDrag(e, uuid!)} title="Drag to reorder">
                          <GripIcon />
                        </span>
                      )}
                    </td>
                  )}
                  {cfg.movable && <td className="num">{i + 1}</td>}
                  {cfg.columns.map((c, ci) => (
                    <td key={c.label} className={c.className}>
                      {c.value(r, ifs) || <span className="muted">{ci === 0 ? "" : "—"}</span>}
                      {ci === 0 && !enabled && <span className="tag">disabled</span>}
                      {ci === 0 && builtin && <span className="tag">built-in</span>}
                    </td>
                  ))}
                  <td className="actions-col">
                    {editable && (
                      <span className="row-actions">
                        {cfg.toggle && (
                          <label className="switch" title={enabled ? "Disable" : "Enable"}>
                            <input
                              type="checkbox"
                              checked={enabled}
                              disabled={busy}
                              onChange={() => void run(() => api.resourceToggle(firewall.id, kind, uuid!, !enabled))}
                              aria-label="Enabled"
                            />
                            <i />
                          </label>
                        )}
                        <button className="icon-btn" onClick={() => setEditor({ mode: "edit", uuid })} title="Edit" aria-label="Edit">
                          <EditIcon />
                        </button>
                        <button
                          className="icon-btn"
                          onClick={() => setEditor({ mode: "duplicate", uuid })}
                          title="Duplicate"
                          aria-label="Duplicate"
                        >
                          <CopyIcon />
                        </button>
                        {confirmDelete === uuid ? (
                          <button
                            className="btn danger small"
                            onClick={() => {
                              setConfirmDelete(null);
                              void run(() => api.resourceDelete(firewall.id, kind, uuid!));
                            }}
                            onBlur={() => setConfirmDelete(null)}
                            autoFocus
                          >
                            Delete?
                          </button>
                        ) : (
                          <button
                            className="icon-btn danger-hover"
                            onClick={() => setConfirmDelete(uuid)}
                            title="Delete"
                            aria-label="Delete"
                          >
                            <TrashIcon />
                          </button>
                        )}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
            {rows && !visible.length && (
              <tr>
                <td className="empty-row" colSpan={cfg.columns.length + (cfg.movable ? 3 : 1)}>
                  {rows.length ? "Nothing matches the search." : `No ${cfg.title.toLowerCase()} yet.`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {showPending && (
        <div className="pending-bar">
          <span className="pending-dot" />
          <span>
            <b>{pending.count}</b> saved {pending.count === 1 ? "change isn't" : "changes aren't"} active yet.
          </span>
          <span className="spacer" />
          {pending.backup && (
            <button className="btn small" onClick={undo} disabled={busy}>
              Discard
            </button>
          )}
          <button className="btn primary small" onClick={apply} disabled={busy}>
            Apply
          </button>
        </div>
      )}
      {showApplied && (
        <div className="pending-bar ok-bar">
          <span>Applied. The firewall is using the new settings.</span>
          <span className="spacer" />
          {pending.backup && (
            <button className="btn small" onClick={undo} disabled={busy}>
              Undo
            </button>
          )}
          <button className="btn small" onClick={() => setPending(undefined)}>
            Dismiss
          </button>
        </div>
      )}

      {editor && (
        <ResourceEditor
          firewall={firewall}
          cfg={cfg}
          editor={editor}
          networks={networks}
          onCancel={() => setEditor(null)}
          onSave={async (uuid, body) => {
            const ok = await run(() => api.resourceSave(firewall.id, kind, uuid, body));
            if (ok) setEditor(null);
            return ok;
          }}
        />
      )}
      {notice && <div className="toast">{notice}</div>}
    </div>
  );
}

function ResourceEditor({
  firewall,
  cfg,
  editor,
  networks,
  onCancel,
  onSave,
}: {
  firewall: Firewall;
  cfg: ResourceConfig;
  editor: NonNullable<Editor>;
  networks: NetworkOptions | null;
  onCancel: () => void;
  onSave: (uuid: string | null, body: Record<string, unknown>) => Promise<boolean>;
}) {
  const [values, setValues] = useState<FormValues | null>(null);
  const [options, setOptions] = useState<Record<string, Option[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [more, setMore] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .resourceGet(firewall.id, cfg.kind, editor.uuid)
      .then((raw) => {
        if (!live) return;
        const loaded = fromApi(cfg.fields, raw);
        const v = { ...loaded.values };
        if (editor.mode === "new") {
          for (const [k, d] of Object.entries(cfg.defaults ?? {})) {
            const opts = loaded.options[k];
            if (!v[k] || (opts && !opts.some((o) => o.value === v[k]))) v[k] = d;
          }
        }
        if (editor.mode === "duplicate") {
          if (cfg.nameKey === "name" || cfg.nameKey === "ifname") v[cfg.nameKey] = `${v[cfg.nameKey]}_copy`;
          else v[cfg.nameKey] = v[cfg.nameKey] ? `${v[cfg.nameKey]} (copy)` : "";
        }
        setValues(v);
        setOptions(loaded.options);
      })
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [firewall.id, cfg, editor]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const addressChoices = useMemo(() => {
    const out: Option[] = [];
    for (const section of ["networks", "aliases"]) {
      for (const [value, label] of Object.entries(networks?.[section]?.items ?? {})) {
        out.push({ value, label: section === "aliases" ? `${label} (alias)` : label });
      }
    }
    return out;
  }, [networks]);

  const set = (k: string, v: string) => setValues((cur) => (cur ? { ...cur, [k]: v } : cur));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!values) return;
    setSaving(true);
    setError(null);
    const ok = await onSave(editor.mode === "edit" ? editor.uuid : null, toApi(cfg.fields, values));
    setSaving(false);
    if (!ok) setError("The firewall didn't accept this. See the message at the bottom of the window.");
  };

  const shown = (f: FieldSpec) => !values || !f.showIf || f.showIf(values);
  const basic = cfg.fields.filter((f) => !f.advanced && shown(f));
  const advanced = cfg.fields.filter((f) => f.advanced && shown(f));

  const renderFields = (fields: FieldSpec[]) => {
    const out: React.ReactNode[] = [];
    for (let i = 0; i < fields.length; i++) {
      const f = fields[i];
      if (f.row) {
        const group = [f];
        while (fields[i + 1]?.row === f.row) group.push(fields[++i]);
        out.push(
          <div className="row" key={f.row + i}>
            {group.map((g) => (
              <FieldInput key={g.key} f={g} values={values!} options={options[g.key]} set={set} />
            ))}
          </div>,
        );
      } else {
        out.push(<FieldInput key={f.key} f={f} values={values!} options={options[f.key]} set={set} />);
      }
    }
    return out;
  };

  const title = `${editor.mode === "edit" ? "Edit" : editor.mode === "duplicate" ? "Duplicate" : "New"} ${cfg.noun}`;
  return (
    <aside className="drawer" role="dialog" aria-modal="true" aria-label={title}>
      <form onSubmit={submit} className="drawer-form">
        <header className="drawer-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="Close">
            <CloseIcon />
          </button>
        </header>
        <div className="drawer-body">
          {!values && !error && <p className="muted">Loading…</p>}
          {values && renderFields(basic)}
          {values && advanced.length > 0 && (
            <details className="more" open={more} onToggle={(e) => setMore((e.target as HTMLDetailsElement).open)}>
              <summary>More options</summary>
              <div className="more-body">{renderFields(advanced)}</div>
            </details>
          )}
          <datalist id="resource-address-choices">
            {addressChoices.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </datalist>
          {error && <p className="error">{error}</p>}
        </div>
        <footer className="drawer-foot">
          <span className="hint">Saved to the firewall, active after Apply.</span>
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!values || saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </footer>
      </form>
    </aside>
  );
}

function FieldInput({
  f,
  values,
  options,
  set,
}: {
  f: FieldSpec;
  values: FormValues;
  options: Option[] | undefined;
  set: (k: string, v: string) => void;
}) {
  const v = values[f.key] ?? "";
  const hint = typeof f.hint === "function" ? f.hint(values) : f.hint;
  if (f.kind === "bool" || f.kind === "boolInverted") {
    return (
      <label className="check">
        <input type="checkbox" checked={v === "1"} onChange={(e) => set(f.key, e.target.checked ? "1" : "0")} />
        {f.label}
      </label>
    );
  }
  let input: React.ReactNode;
  if (f.kind === "select") {
    const opts = options ?? [];
    input = (
      <select value={v} onChange={(e) => set(f.key, e.target.value)}>
        {!opts.some((o) => o.value === v) && <option value={v}>{v || "Default"}</option>}
        {opts.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label || "Default"}
          </option>
        ))}
      </select>
    );
  } else if (f.kind === "multiselect") {
    const sel = new Set(v.split(",").filter(Boolean));
    const toggle = (val: string) => {
      const next = new Set(sel);
      if (next.has(val)) next.delete(val);
      else next.add(val);
      set(f.key, [...next].join(","));
    };
    const opts = options ?? [];
    input = opts.length ? (
      <div className="if-list">
        {opts.map((o) => (
          <label key={o.value} className={`if-chip${sel.has(o.value) ? " on" : ""}`}>
            <input type="checkbox" checked={sel.has(o.value)} onChange={() => toggle(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
    ) : (
      <span className="hint">None available.</span>
    );
  } else if (f.kind === "lines") {
    input = <textarea rows={6} value={v} onChange={(e) => set(f.key, e.target.value)} spellCheck={false} />;
  } else {
    input = (
      <input
        type={f.kind === "number" ? "number" : "text"}
        value={v}
        list={f.kind === "address" ? "resource-address-choices" : undefined}
        placeholder={f.placeholder}
        onChange={(e) => set(f.key, e.target.value)}
        spellCheck={false}
      />
    );
  }
  const Wrapper = f.kind === "multiselect" ? "div" : "label";
  return (
    <Wrapper className="field">
      <span>{f.label}</span>
      {input}
      {hint && <p className="hint">{hint}</p>}
    </Wrapper>
  );
}
