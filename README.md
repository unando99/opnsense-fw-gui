# OPNsense Rules

A cross-platform desktop app (macOS, Windows, Linux) for managing OPNsense firewall rules through the OPNsense REST API.

> Requires the latest OPNsense release. Older releases don't expose every firewall feature through the API.

![Zone matrix and rules](docs/screenshots/overview.png)

## Features

- **Zone matrix**: a Unifi-style grid of which zone may reach which, worked out from your actual rules. Click a cell to see the rules behind it.
- **Rules**: filter by zone, interface, action, protocol, alias or category; add, edit, duplicate, delete, enable/disable; drag to reorder.
- **Safe apply**: changes are staged and shown in the matrix first. Review warns if a change would cut this app off from the firewall, a config backup is taken before applying, and Undo restores it.
- **Aliases, zones (interface groups) and NAT** (port forward, outbound, one-to-one).
- **Zone setup wizard**: turns per-VLAN interfaces into zones and merges the rules they share, without changing what's allowed.
- **Export and import**: export just the rules as CSV, or everything they depend on (rules, automatic rules, aliases, zones, interfaces, port forwards, outbound and one-to-one NAT, and the zone matrix) as a ZIP with one CSV per section, for example to have an LLM review the whole policy. Import the ZIP (or a rules CSV) to compare it with the firewall and confirm each change: alias, zone and NAT changes are saved and applied with a backup you can undo, and rule changes are staged for review.
- **New rule wizard**: build a rule step by step (action, from, to, traffic), with a tooltip on every option.
- **Policy routing and schedules**: send a rule's traffic through a chosen gateway (for example a VPN), or only apply it during a schedule.
- **Config backups**: browse the firewall's configuration history, see what each save changed, download a copy, or restore an earlier version.
- **Automatic updates**: the app checks GitHub releases on start and installs signed updates when you click Install.
- **Several firewalls**, each with its own API key stored in the OS keychain.
- Light, dark or follow-system theme.

| | |
| --- | --- |
| ![Review before apply](docs/screenshots/review-apply.png) | ![Zone setup wizard](docs/screenshots/zone-setup.png) |
| ![CSV import](docs/screenshots/csv-import.png) | ![Aliases](docs/screenshots/aliases.png) |
| ![Port forward editor](docs/screenshots/port-forward.png) | ![Dark theme](docs/screenshots/overview-dark.png) |

Screenshots use example data.

## Installing

Each merge to `main` publishes a [release](../../releases/latest). On Fedora or other RPM systems:

```sh
sudo dnf install https://github.com/unando99/opnsense-fw-gui/releases/latest/download/opnsense-rules.x86_64.rpm
```

On Debian or Ubuntu, download `opnsense-rules_amd64.deb` from the release and run `sudo apt install ./opnsense-rules_amd64.deb`. The macOS and Windows installers aren't code-signed yet, so the OS will warn the first time you open them.

## How API keys are stored

API keys and secrets are stored only in the operating system's secure credential store:

- macOS: Keychain
- Windows: Credential Manager
- Linux: Secret Service (GNOME Keyring, KWallet, or another compatible service)

They are never written to the settings file, the repository, or logs, and the UI never reads them back.
The settings file (`firewalls.json` in the app's config directory) holds only each firewall's name, address and TLS setting.

Connections must use HTTPS. For firewalls that use OPNsense's default self-signed certificate, the per-firewall "Allow self-signed certificate" option turns off certificate verification.

## Creating an API key in OPNsense

1. Go to **System › Access › Users** and add a user for this app (tick **Generate a scrambled password**).
2. Under **Privileges**, add the **Firewall** privileges for rules, aliases, groups, NAT and categories, plus **Interfaces: Groups**, **Status: Interfaces** (zone subnets for the matrix) and **System: Configuration: History** (for undo). Avoid **All pages**.
3. Save, edit the user again and click **+** under **API keys**. OPNsense downloads `apikey.txt`.
4. In the app, click **+** next to Firewalls, then **Load apikey.txt**.

The app shows the same steps when you add a firewall.

## Development

Prerequisites: Node.js 22+, Rust (stable), and the [Tauri system dependencies](https://tauri.app/start/prerequisites/) for your OS.

```sh
npm install
npm run tauri dev     # run the app with hot reload
npm run tauri build   # build installers into src-tauri/target/release/bundle
npm test              # UI unit tests
cd src-tauri && cargo test
```

Code layout:

- `src/` - React + TypeScript UI
- `src/rules.ts` - rule model and grid filtering (mirrors OPNsense's interface/floating/group logic)
- `src/staging.ts` - unapplied rule changes, kept locally until Apply
- `src-tauri/src/changes.rs` - applies a batch of changes, rolling back if one fails
- `src/matrix.ts` - zone matrix: which zone may reach which, derived from the rules
- `src-tauri/src/opnsense.rs` - OPNsense API client
- `src-tauri/src/secrets.rs` - OS keychain storage
- `src-tauri/src/store.rs` - non-secret firewall profiles
- `src-tauri/src/lib.rs` - commands exposed to the UI

CI builds installers for all three platforms on every pull request (see the Actions tab, under artifacts). They are unsigned for now.

## License

[MIT](LICENSE)
