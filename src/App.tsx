import { useEffect, useState } from "react";
import { api, errorMessage, type ConnectionReport, type Firewall } from "./api";
import { FirewallDialog } from "./components/FirewallDialog";
import "./App.css";

type DialogState = { mode: "closed" } | { mode: "add" } | { mode: "edit"; firewall: Firewall };

export default function App() {
  const [firewalls, setFirewalls] = useState<Firewall[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>({ mode: "closed" });
  const [loadError, setLoadError] = useState<string | null>(null);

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
        <div className="sidebar-header">
          <h1>Firewalls</h1>
          <button onClick={() => setDialog({ mode: "add" })} title="Add a firewall" aria-label="Add a firewall">
            +
          </button>
        </div>
        <ul>
          {firewalls.map((fw) => (
            <li key={fw.id}>
              <button className={fw.id === selectedId ? "fw active" : "fw"} onClick={() => setSelectedId(fw.id)}>
                <span className="fw-name">{fw.name}</span>
                <span className="fw-url">{fw.url}</span>
              </button>
            </li>
          ))}
        </ul>
        {loadError && <p className="error">{loadError}</p>}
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
            <button onClick={() => setDialog({ mode: "add" })}>Add a firewall</button>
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

  return (
    <section className="details">
      <header>
        <div>
          <h2>{firewall.name}</h2>
          <p className="muted">{firewall.url}</p>
        </div>
        <div className="actions">
          <button className="secondary" onClick={test} disabled={status === "testing"}>
            {status === "testing" ? "Testing…" : "Test connection"}
          </button>
          <button className="secondary" onClick={onEdit}>
            Edit
          </button>
          {confirmRemove ? (
            <>
              <button className="danger" onClick={remove}>
                Remove and delete key
              </button>
              <button className="secondary" onClick={() => setConfirmRemove(false)}>
                Keep
              </button>
            </>
          ) : (
            <button className="secondary" onClick={() => setConfirmRemove(true)}>
              Remove
            </button>
          )}
        </div>
      </header>

      {status === "error" && <p className="error">{message}</p>}
      {report && (
        <p className="ok">
          Connected. {report.ruleCount} firewall rules and {report.aliasCount} aliases visible.
        </p>
      )}
      {firewall.allowInsecureTls && <p className="warning">Certificate checks are off for this firewall.</p>}

      <div className="placeholder">The rules grid arrives in the next step.</div>
    </section>
  );
}
