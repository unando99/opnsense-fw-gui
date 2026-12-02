import { useRef, useState } from "react";
import { api, errorMessage, parseApiKeyFile, type ConnectionReport, type Firewall } from "../api";
import { ApiKeyHelp } from "./ApiKeyHelp";

interface Props {
  /** The firewall being edited, or undefined when adding a new one. */
  existing?: Firewall;
  onClose: () => void;
  onSaved: (fw: Firewall) => void;
}

type TestState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "ok"; report: ConnectionReport }
  | { status: "error"; message: string };

export function FirewallDialog({ existing, onClose, onSaved }: Props) {
  const editing = !!existing;
  const [name, setName] = useState(existing?.name ?? "");
  const [url, setUrl] = useState(existing?.url ?? "");
  const [allowInsecureTls, setAllowInsecureTls] = useState(existing?.allowInsecureTls ?? false);
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [test, setTest] = useState<TestState>({ status: "idle" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const hasNewKey = apiKey.trim() !== "" || apiSecret.trim() !== "";

  async function loadKeyFile(file: File) {
    const parsed = parseApiKeyFile(await file.text());
    if (!parsed.key || !parsed.secret) {
      setError("That file doesn't look like an OPNsense apikey.txt. It should have key= and secret= lines.");
      return;
    }
    setApiKey(parsed.key);
    setApiSecret(parsed.secret);
    setError(null);
  }

  async function runTest() {
    setTest({ status: "running" });
    try {
      const report =
        editing && !hasNewKey
          ? await api.testFirewall(existing!.id)
          : await api.testNewConnection({ url, allowInsecureTls, apiKey, apiSecret });
      setTest({ status: "ok", report });
    } catch (e) {
      setTest({ status: "error", message: errorMessage(e) });
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const fw = await api.saveFirewall({
        id: existing?.id,
        name,
        url,
        allowInsecureTls,
        apiKey: hasNewKey ? apiKey : undefined,
        apiSecret: hasNewKey ? apiSecret : undefined,
      });
      onSaved(fw);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="fw-dialog-title">
      <form className="dialog" onSubmit={save}>
        <h2 id="fw-dialog-title">{editing ? `Edit ${existing!.name}` : "Add a firewall"}</h2>

        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Home firewall" autoFocus />
        </label>

        <label>
          Address
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://192.168.1.1"
            spellCheck={false}
          />
        </label>

        <label className="checkbox">
          <input type="checkbox" checked={allowInsecureTls} onChange={(e) => setAllowInsecureTls(e.target.checked)} />
          Allow self-signed certificate
        </label>
        {allowInsecureTls && (
          <p className="warning">
            The connection is still encrypted, but the app won't verify it is talking to your firewall. Only use this
            on a network you trust.
          </p>
        )}

        <fieldset>
          <legend>API key</legend>
          {editing && <p className="muted">A key is already stored. Leave these blank to keep it.</p>}
          <ApiKeyHelp />
          <label>
            Key
            <input value={apiKey} onChange={(e) => setApiKey(e.target.value)} spellCheck={false} autoComplete="off" />
          </label>
          <label>
            Secret
            <input
              type="password"
              value={apiSecret}
              onChange={(e) => setApiSecret(e.target.value)}
              autoComplete="off"
            />
          </label>
          <button type="button" className="btn" onClick={() => fileInput.current?.click()}>
            Load apikey.txt
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".txt,text/plain"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadKeyFile(f);
              e.target.value = "";
            }}
          />
        </fieldset>

        <div className="test-row">
          <button type="button" className="btn" onClick={runTest} disabled={test.status === "running"}>
            {test.status === "running" ? "Testing…" : "Test connection"}
          </button>
          {test.status === "ok" && (
            <span className="ok">
              Connected. {test.report.ruleCount} rules and {test.report.aliasCount} aliases visible.
            </span>
          )}
          {test.status === "error" && <span className="error">{test.message}</span>}
        </div>

        {error && <p className="error">{error}</p>}

        <div className="actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
