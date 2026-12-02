export function ApiKeyHelp() {
  return (
    <details className="help">
      <summary>How do I create an API key?</summary>
      <ol>
        <li>Sign in to the OPNsense web interface as an administrator.</li>
        <li>
          Go to <b>System › Access › Users</b> and click <b>+</b> to add a user just for this app, for example{" "}
          <code>fw-gui</code>. Tick <b>Generate a scrambled password</b>, since nobody will sign in as this user.
        </li>
        <li>
          Under <b>Privileges</b>, add the <b>Firewall</b> entries this app manages: rules, aliases, groups, NAT and
          categories (search for “Firewall”), plus <b>Interfaces: Groups</b> for zones, <b>Status: Interfaces</b> so the matrix can see each zone's subnets, and{" "}
          <b>System: Configuration: History</b> so the app can take a backup and undo. Avoid <b>All pages</b>, which
          grants full admin rights.
        </li>
        <li>Save the user.</li>
        <li>
          Edit the user again and, under <b>API keys</b>, click <b>+</b>. Your browser downloads a file named like{" "}
          <code>apikey.txt</code> with a <code>key=</code> and a <code>secret=</code> line. The secret is shown only
          once.
        </li>
        <li>
          Click <b>Load apikey.txt</b> below to fill in both fields, or paste them in. Then delete the downloaded file.
        </li>
      </ol>
      <p className="muted">
        This app stores the key in your computer’s secure store (Keychain on macOS, Credential Manager on Windows,
        Secret Service on Linux). It is never written to a plain file. This app requires the latest OPNsense
        release.
      </p>
    </details>
  );
}
