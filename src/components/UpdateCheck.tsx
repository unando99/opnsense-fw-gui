import { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, errorMessage } from "../api";

/** True when version `a` is newer than `b` (dotted numbers). */
export function isNewer(a: string, b: string): boolean {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

type State =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "available"; update: Update }
  /** A newer release exists but can't be installed from here (no signed update for it). */
  | { kind: "manual"; version: string; url: string }
  | { kind: "installing"; percent: number | null }
  | { kind: "error"; message: string };

/**
 * Checks GitHub releases for a newer signed build when the app starts, and
 * offers to install it. Updates are verified against the public key built
 * into the app before anything is installed.
 */
export function UpdateCheck() {
  const [version, setVersion] = useState("");
  const [state, setState] = useState<State>({ kind: "idle" });

  const run = useCallback(async (quiet: boolean) => {
    setState({ kind: "checking" });
    let failure: unknown = null;
    try {
      const update = await check();
      if (update) return setState({ kind: "available", update });
    } catch (e) {
      failure = e;
    }
    // No signed update to install: see whether GitHub has a newer release to download by hand.
    try {
      const [current, latest] = await Promise.all([getVersion(), api.latestRelease()]);
      if (isNewer(latest.version, current)) return setState({ kind: "manual", ...latest });
      return setState({ kind: "current" });
    } catch (e) {
      failure ??= e;
    }
    // On start, stay quiet about network problems; the button reports them.
    setState(quiet ? { kind: "idle" } : { kind: "error", message: errorMessage(failure) });
  }, []);

  useEffect(() => {
    getVersion().then(setVersion, () => setVersion(""));
    void run(true);
  }, [run]);

  const install = async (update: Update) => {
    let total = 0;
    let done = 0;
    setState({ kind: "installing", percent: null });
    try {
      await update.downloadAndInstall((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength ?? 0;
        if (ev.event === "Progress") {
          done += ev.data.chunkLength;
          setState({ kind: "installing", percent: total ? Math.round((done / total) * 100) : null });
        }
      });
      await relaunch();
    } catch (e) {
      setState({ kind: "error", message: errorMessage(e) });
    }
  };

  return (
    <div className="update-box">
      {state.kind === "available" ? (
        <>
          <b>Version {state.update.version} is available</b>
          {state.update.body && <span className="update-notes">{state.update.body}</span>}
          <button className="btn primary small" onClick={() => void install(state.update)}>
            Install and restart
          </button>
        </>
      ) : state.kind === "manual" ? (
        <>
          <b>Version {state.version} is available</b>
          <span className="update-notes">Download and install it to update. Your firewalls and settings are kept.</span>
          <button className="btn primary small" onClick={() => void openUrl(state.url)}>
            Download
          </button>
        </>
      ) : state.kind === "installing" ? (
        <span>Installing update{state.percent !== null ? ` ${state.percent}%` : "…"}</span>
      ) : (
        <span className="update-line">
          <span>Version {version || "…"}</span>
          <button
            className="link"
            onClick={() => void run(false)}
            disabled={state.kind === "checking"}
            title="Look for a newer version on GitHub"
          >
            {state.kind === "checking" ? "Checking…" : state.kind === "current" ? "Up to date" : "Check for updates"}
          </button>
        </span>
      )}
      {state.kind === "error" && <span className="update-error" title={state.message}>Couldn't update: {state.message}</span>}
    </div>
  );
}
