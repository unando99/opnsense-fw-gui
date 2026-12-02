import { useCallback, useEffect, useState } from "react";
import { api, errorMessage, type Backup, type Firewall } from "../api";
import { CloseIcon, RefreshIcon, TrashIcon } from "./Icons";

interface Props {
  firewall: Firewall;
}

const when = (b: Backup) => {
  const t = Number(b.time);
  const d = Number.isFinite(t) && t > 0 ? new Date(t * 1000) : b.time_iso ? new Date(b.time_iso) : null;
  return d ? d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : b.time;
};
const size = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const fileName = (fw: Firewall, b: Backup) => `${fw.name.replace(/[^\w.-]+/g, "_")}-${b.id}`;

/** OPNsense writes a history entry each time the configuration is saved. This lists them and restores one. */
export function BackupsView({ firewall }: Props) {
  const [items, setItems] = useState<Backup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "restore" | "delete"; backup: Backup } | null>(null);
  const [diff, setDiff] = useState<{ title: string; lines: string[] } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await api.backupList(firewall.id);
      setItems(res.items ?? []);
    } catch (e) {
      setError(errorMessage(e));
      setItems([]);
    }
  }, [firewall.id]);

  useEffect(() => {
    setItems(null);
    setDiff(null);
    setConfirm(null);
    void load();
  }, [load]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const download = (b: Backup) =>
    run(`download:${b.id}`, async () => {
      const xml = await api.backupDownload(firewall.id, b.id);
      const saved = await api.saveTextFile(fileName(firewall, b), xml);
      if (saved) setNotice(`Saved to ${saved}`);
    });

  const showDiff = (b: Backup, i: number) =>
    run(`diff:${b.id}`, async () => {
      const older = items?.[i + 1];
      if (!older) return setDiff({ title: "This is the oldest entry, so there's nothing to compare it with.", lines: [] });
      const lines = await api.backupDiff(firewall.id, b.id, older.id);
      setDiff({ title: `Changes saved ${when(b)}${b.description ? `: ${b.description}` : ""}`, lines });
    });

  const restore = (b: Backup) =>
    run(`restore:${b.id}`, async () => {
      await api.backupRestore(firewall.id, b.id);
      setConfirm(null);
      setNotice(`Restored the configuration from ${when(b)} and reloaded the firewall rules. Reload the other tabs to see it.`);
      await load();
    });

  const remove = (b: Backup) =>
    run(`delete:${b.id}`, async () => {
      await api.backupDelete(firewall.id, b.id);
      setConfirm(null);
      await load();
    });

  const latest = items?.[0];

  return (
    <div className="workspace">
      <div className="card rules-card resource-card">
        <div className="card-head">
          <h3>Config backups</h3>
          <span className="hint">{items ? `${items.length} saved versions` : ""}</span>
          <span className="spacer" />
          <button className="icon-btn" onClick={() => void load()} disabled={!!busy} title="Reload" aria-label="Reload">
            <RefreshIcon />
          </button>
          <button
            className="btn primary small"
            disabled={!latest || !!busy}
            onClick={() => latest && download(latest)}
            title="Save the firewall's current configuration (config.xml) to this computer"
          >
            Download current config
          </button>
        </div>
        <p className="blurb">
          OPNsense saves a copy of its configuration every time something changes, including every apply from this app. Restore
          one to roll the firewall back to that moment, or download it to keep a copy off the firewall. Restoring reloads the
          firewall rules, NAT and aliases right away; changes to interfaces or other services may need a reboot.
        </p>
        {error && <p className="error pad">{error}</p>}
        {notice && (
          <div className="pending-bar ok-bar">
            <span>{notice}</span>
            <span className="spacer" />
            <button className="icon-btn" onClick={() => setNotice(null)} aria-label="Dismiss">
              <CloseIcon />
            </button>
          </div>
        )}
        {confirm && (
          <div className="pending-bar">
            <span className="pending-dot" />
            <span>
              {confirm.kind === "restore" ? (
                <>
                  <b>Restore the configuration from {when(confirm.backup)}?</b> Everything changed since then is rolled back. The
                  current version stays in this list, so you can undo by restoring it.
                </>
              ) : (
                <>
                  <b>Delete the saved version from {when(confirm.backup)}?</b> This can't be undone.
                </>
              )}
            </span>
            <span className="spacer" />
            <button className="btn small" onClick={() => setConfirm(null)} disabled={!!busy}>
              Cancel
            </button>
            <button
              className={`btn small ${confirm.kind === "restore" ? "primary" : "danger"}`}
              disabled={!!busy}
              onClick={() => (confirm.kind === "restore" ? restore(confirm.backup) : remove(confirm.backup))}
            >
              {busy ? "Working…" : confirm.kind === "restore" ? "Restore" : "Delete"}
            </button>
          </div>
        )}
        <div className="grid-wrap">
          <table className="grid">
            <thead>
              <tr>
                <th>Saved</th>
                <th>Change</th>
                <th>By</th>
                <th className="num">Size</th>
                <th className="actions-col" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {items === null && (
                <tr>
                  <td className="empty-row" colSpan={5}>
                    Loading…
                  </td>
                </tr>
              )}
              {items?.length === 0 && !error && (
                <tr>
                  <td className="empty-row" colSpan={5}>
                    No saved versions yet.
                  </td>
                </tr>
              )}
              {items?.map((b, i) => (
                <tr key={b.id} className={confirm?.backup.id === b.id ? "selected" : undefined}>
                  <td className="nowrap">
                    {when(b)}
                    {i === 0 && <span className="tag">current</span>}
                  </td>
                  <td>{b.description || <span className="muted">—</span>}</td>
                  <td className="muted">{b.username}</td>
                  <td className="num muted">{size(b.filesize)}</td>
                  <td className="actions-col">
                    <span className="row-actions backup-actions">
                      <button className="btn small" onClick={() => showDiff(b, i)} disabled={!!busy} title="See what changed in this save">
                        Changes
                      </button>
                      <button className="btn small" onClick={() => download(b)} disabled={!!busy} title="Save this version to this computer">
                        Download
                      </button>
                      <button
                        className="btn small"
                        onClick={() => setConfirm({ kind: "restore", backup: b })}
                        disabled={!!busy || i === 0}
                        title={i === 0 ? "This is the configuration the firewall is running now" : "Roll the firewall back to this version"}
                      >
                        Restore
                      </button>
                      <button
                        className="icon-btn danger-hover"
                        onClick={() => setConfirm({ kind: "delete", backup: b })}
                        disabled={!!busy || i === 0}
                        title="Delete this saved version"
                        aria-label="Delete"
                      >
                        <TrashIcon />
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {diff && (
        <div className="overlay" role="dialog" aria-modal="true" aria-label="Changes" onClick={() => setDiff(null)}>
          <div className="dialog wizard" onClick={(e) => e.stopPropagation()}>
            <header className="wizard-head">
              <h3>{diff.title}</h3>
              <button className="icon-btn" onClick={() => setDiff(null)} aria-label="Close">
                <CloseIcon />
              </button>
            </header>
            <div className="wizard-body">
              {diff.lines.length === 0 ? (
                <p className="muted">No differences.</p>
              ) : (
                <pre className="config-diff">
                  {diff.lines.map((l, i) => (
                    <span
                      key={i}
                      className={
                        l.startsWith("+++") || l.startsWith("---")
                          ? "meta"
                          : l.startsWith("+")
                            ? "add"
                            : l.startsWith("-")
                              ? "del"
                              : l.startsWith("@@")
                                ? "meta"
                                : undefined
                      }
                    >
                      {l}
                      {"\n"}
                    </span>
                  ))}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
