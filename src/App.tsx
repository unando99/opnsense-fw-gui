import { useEffect, useState } from "react";
import { api, errorMessage, type ConnectionReport, type Firewall } from "./api";
import { FirewallDialog } from "./components/FirewallDialog";
import { EditIcon, PlugIcon, PlusIcon, ShieldIcon, TrashIcon } from "./components/Icons";
import { pendingKey, ResourceView, type PendingState } from "./components/ResourceView";
import { RulesView } from "./components/RulesView";
import { BackupsView } from "./components/BackupsView";
import { UpdateCheck } from "./components/UpdateCheck";
import type { ResourceKind } from "./resources";
import { applyTheme, loadTheme, type ThemeChoice } from "./theme";
import "./App.css";

type DialogState = { mode: "closed" } | { mode: "add" } | { mode: "edit"; firewall: Firewall };

export default function App() {
  const [firewalls, setFirewalls] = useState<Firewall[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>({ mode: "closed" });
  const [loadError, setLoadError] = useState<string | null>(null);
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  const pickTheme = (t: ThemeChoice) => {
    setTheme(t);
    applyTheme(t);
  };

  async function refresh(selectId?: string) {
    try {
      const list = await api.listFirewalls();
      setFirewalls(list);
      setSelectedId((cur) => selectId ?? (list.some((f) => f.id === cur) ? cur : (list[0]?.id ?? null)));
      setLoadError(null);
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  const selected = firewalls.find((f) => f.id === selectedId);

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            <ShieldIcon />
          </span>
          <span>
            OPNsense <b>Rules</b>
          </span>
        </div>
        <div className="sidebar-section">
          <span>Firewalls</span>
          <button className="icon-btn on-dark" onClick={() => setDialog({ mode: "add" })} title="Add a firewall" aria-label="Add a firewall">
            <PlusIcon />
          </button>
        </div>
        <ul>
          {firewalls.map((fw) => (
            <li key={fw.id}>
              <button className={fw.id === selectedId ? "fw active" : "fw"} onClick={() => setSelectedId(fw.id)}>
                <span className="fw-name">{fw.name}</span>
                <span className="fw-url">{fw.url.replace(/^https:\/\//, "")}</span>
              </button>
            </li>
          ))}
        </ul>
        {loadError && <p className="error pad">{loadError}</p>}
        <UpdateCheck />
        <div className="theme-switch" role="radiogroup" aria-label="Theme">
          {(["system", "light", "dark"] as const).map((t) => (
            <button key={t} role="radio" aria-checked={theme === t} className={theme === t ? "on" : undefined} onClick={() => pickTheme(t)}>
              {t === "system" ? "System" : t === "light" ? "Light" : "Dark"}
            </button>
          ))}
        </div>
      </aside>

      <main>
        {selected ? (
          <FirewallDetails
            key={selected.id}
            firewall={selected}
            onEdit={() => setDialog({ mode: "edit", firewall: selected })}
            onRemoved={() => void refresh()}
          />
        ) : (
          <div className="empty">
            <h2>Add your first firewall</h2>
            <p>Connect to an OPNsense firewall with an API key to manage its rules.</p>
            <button className="btn primary" onClick={() => setDialog({ mode: "add" })}>Add a firewall</button>
          </div>
        )}
      </main>

      {dialog.mode !== "closed" && (
        <FirewallDialog
          existing={dialog.mode === "edit" ? dialog.firewall : undefined}
          onClose={() => setDialog({ mode: "closed" })}
          onSaved={(fw) => {
            setDialog({ mode: "closed" });
            void refresh(fw.id);
          }}
        />
      )}
    </div>
  );
}

function FirewallDetails({
  firewall,
  onEdit,
  onRemoved,
}: {
  firewall: Firewall;
  onEdit: () => void;
  onRemoved: () => void;
}) {
  const [report, setReport] = useState<ConnectionReport | null>(null);
  const [status, setStatus] = useState<"idle" | "testing" | "error">("idle");
  const [message, setMessage] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [tab, setTab] = useState<Tab>("rules");
  const [natKind, setNatKind] = useState<ResourceKind>("portForward");
  const [pending, setPending] = useState<Record<string, PendingState | undefined>>({});

  async function test() {
    setStatus("testing");
    try {
      setReport(await api.testFirewall(firewall.id));
      setStatus("idle");
    } catch (e) {
      setReport(null);
      setMessage(errorMessage(e));
      setStatus("error");
    }
  }

  useEffect(() => {
    void test();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firewall.id, firewall.url, firewall.allowInsecureTls]);

  async function remove() {
    try {
      await api.removeFirewall(firewall.id);
      onRemoved();
    } catch (e) {
      setMessage(errorMessage(e));
      setStatus("error");
    }
  }

  const state = status === "testing" ? "testing" : status === "error" ? "error" : report ? "ok" : "testing";
  return (
    <section className="details">
      <header className="page-head">
        <div className="title">
          <h2>{firewall.name}</h2>
          <span className={`status status-${state}`}>
            <i />
            {state === "ok" ? "Connected" : state === "error" ? "Connection problem" : "Checking…"}
          </span>
          <span className="muted url">{firewall.url}</span>
          {firewall.allowInsecureTls && (
            <span className="tag warn" title="Certificate checks are off for this firewall">
              self-signed
            </span>
          )}
        </div>
        <div className="head-actions">
          <button className="icon-btn" onClick={test} disabled={status === "testing"} title="Test connection" aria-label="Test connection">
            <PlugIcon />
          </button>
          <button className="icon-btn" onClick={onEdit} title="Edit firewall" aria-label="Edit firewall">
            <EditIcon />
          </button>
          {confirmRemove ? (
            <span className="confirm">
              Remove and delete its key?
              <button className="btn danger" onClick={remove}>
                Remove
              </button>
              <button className="btn" onClick={() => setConfirmRemove(false)}>
                Cancel
              </button>
            </span>
          ) : (
            <button className="icon-btn" onClick={() => setConfirmRemove(true)} title="Remove firewall" aria-label="Remove firewall">
              <TrashIcon />
            </button>
          )}
        </div>
      </header>
      {status === "error" && <p className="banner error-banner">{message}</p>}
      <nav className="tabs" role="tablist">
        {TABS.map((t) => {
          const p = TAB_PENDING[t.id] && pending[TAB_PENDING[t.id]];
          return (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? "on" : undefined} onClick={() => setTab(t.id)}>
              {t.label}
              {p && !p.applied && p.count > 0 && <i className="tab-dot" title="Changes not applied yet" />}
            </button>
          );
        })}
      </nav>
      {tab === "rules" && <RulesView firewall={firewall} />}
      {tab === "backups" && <BackupsView firewall={firewall} />}
      {tab !== "rules" && tab !== "backups" && (() => {
        const kind: ResourceKind = tab === "aliases" ? "alias" : tab === "zones" ? "group" : natKind;
        const key = pendingKey(kind);
        return (
          <div className="workspace">
            <ResourceView
              firewall={firewall}
              kind={kind}
              pending={pending[key]}
              setPending={(p) => setPending((cur) => ({ ...cur, [key]: p }))}
              headerExtra={
                tab === "nat" && (
                  <div className="segmented" role="tablist" aria-label="NAT type">
                    {NAT_KINDS.map((n) => (
                      <button key={n.kind} className={natKind === n.kind ? "on" : undefined} onClick={() => setNatKind(n.kind)}>
                        {n.label}
                      </button>
                    ))}
                  </div>
                )
              }
            />
          </div>
        );
      })()}
    </section>
  );
}

type Tab = "rules" | "aliases" | "zones" | "nat" | "backups";
const TABS: { id: Tab; label: string }[] = [
  { id: "rules", label: "Rules" },
  { id: "aliases", label: "Aliases" },
  { id: "zones", label: "Zones" },
  { id: "nat", label: "NAT" },
  { id: "backups", label: "Backups" },
];
const NAT_KINDS: { kind: ResourceKind; label: string }[] = [
  { kind: "portForward", label: "Port forward" },
  { kind: "outbound", label: "Outbound" },
  { kind: "oneToOne", label: "One-to-one" },
];
const TAB_PENDING: Record<Tab, string> = { rules: "", aliases: "alias", zones: "group", nat: "nat", backups: "" };
