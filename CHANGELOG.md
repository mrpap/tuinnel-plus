# Changelog

## Unreleased

- Fix: the package on npm reported its version with a commit hash after it, for example `0.1.6 (4920159)` from `--version` and in the web UI. The release workflow now tags the commit before it builds the package

## 0.1.6

- Tunnels can have a display name, set in the web UI, the terminal dashboard or with `add --label`. It is shown instead of the subdomain and lists are sorted by it, so related tunnels stay together. The subdomain, DNS record and Cloudflare tunnel stay as they are, and changing only the display name does not restart a running tunnel
- The sidebars list tunnels alphabetically. The web UI's sidebar shows the port next to the name and each tunnel's full address below it
- The web UI's sidebar counter reads "13 of 15 running" instead of "13/15", which looked like a limit
- Saving a tunnel's settings without changing its port or protocol no longer restarts it, and other open dashboards see the change right away
- `list` has a Display name column and is sorted by it; `list --json` includes `label`
- Web UI: when a slow save, add or delete finishes after you have moved to another page, you stay there instead of being taken back; a short notice says it is done
- Fix: with cloudflared 2026.12.2 or newer, which new installs download, tunnels stayed at "connecting" even though they worked. cloudflared added a field to the line that reports a connection, and tuinnel-plus now reads that line's fields by name
- Fix: a tunnel started while its local service was down kept showing a Cloudflare error after the service came up, when the service listened only on IPv6 (`::1`), as Vite and other Node dev servers do on macOS. A tunnel started while nothing answers now sends traffic to `localhost`, which reaches the service on either address whenever it starts. Where `localhost` doesn't cover the address the service uses (on many Linux systems `localhost` is IPv4 only), the background service points the tunnel at that exact address within a few seconds and notes it in the tunnel's log. A service that answers on both addresses is still reached on `127.0.0.1`. For HTTPS services reached through `localhost`, cloudflared sends `localhost` as the TLS server name; certificates are still not checked
- The background service checks that each running tunnel's local port answers: every 5 seconds while nothing does, every 15 seconds once it does. While nothing answers, the web UI shows the tunnel as "port down" with a note that visitors get an error page, and the terminal dashboard and `status` show it as port down too. While a tunnel runs, the web UI's Origin row shows where it sends traffic
- Fix: `status` reported a service that listens only on IPv6 as port down
- Fix: when the background service started a tunnel at the same moment as `up` or a dashboard did (for example right after the service starts and brings back the tunnels that were running), two cloudflared processes were launched for it. The extra one wasn't stopped with the tunnel or the service, and kept running in the background. A second start now joins the first. Stopping, deleting, renaming or changing the port of a tunnel while it is still starting, or stopping the service then, cancels the start instead of leaving a process behind, and a stop made then is remembered
- Releases are tagged and published automatically when a new version is merged into `main`

## 0.1.5

- When the background service is running, `add`, `up` and `password set` go through it instead of writing the config file themselves, so a change made at the same moment in the web UI or the service can no longer be overwritten. `add` now also creates the Cloudflare tunnel and DNS record right away, like the web UI, so a wrong zone or token shows up immediately
- Tunnels added to the config file by hand are picked up by the running service when you run `add` or `up`, and now also appear in open web UI and terminal dashboards without a reconnect
- Creating a tunnel without a Cloudflare API token now says to run `tuinnel-plus init`, in the web UI too
- `add` warns when another tunnel already uses the same port
- Fix: after the terminal dashboard's first-run setup, it showed "No tunnels configured yet" even when tunnels existed, and a tunnel added from another terminal could cut the setup off
- Fix: the bars under "Responses by status" in a tunnel's metrics were always empty
- Fix: opening the web UI directly on Settings showed remote access as off even when it was on, so pressing Save there turned it off
- Fix: when the terminal dashboard reconnected to a restarted service, a tunnel change that happened during the reconnect could be missed, so the dashboard showed an old state
- The terminal dashboard and CLI notice a service that stopped answering and reconnect instead of waiting forever, and wait longer between attempts while it keeps failing
- The web UI shows the version on its own row at the bottom of the sidebar
- Fix: the version shown in the web UI and by `--version` came from `package.json` when tuinnel-plus started, so a build could show a newer version than it was built from. The version is now fixed when tuinnel-plus is built, and a build made from anything other than a release also shows its commit, for example `0.1.4 (702daf5)` from `--version`
- The release and CI workflows use the Node 24 versions of GitHub's checkout and setup-node actions
- The README and the repository's Sponsor button link to a way to support the project

## 0.1.4

- `tuinnel-plus service install` now works on Linux too: it sets up a systemd user service that starts at boot and restarts if it crashes. It turns on lingering when your system allows it, so the service also runs on a headless machine where nobody logs in; otherwise it shows the one command to run. `service status` and `service uninstall` work on Linux as well
- The README explains lingering for people who write their own systemd unit
- Fix: `service install` said it had succeeded even when the service could not start, for example because tuinnel-plus was already running outside it; it now says so and tells you which process to stop (macOS and Linux)
- The downloaded `cloudflared` is checked against the SHA-256 checksum GitHub publishes for it, and is not installed if it doesn't match
- Fix: pressing Esc in the terminal dashboard's Add and Edit forms threw away what you had typed; it now asks first
- Fix: signing out or changing the password did not stop live updates in browser tabs that were already open; those tabs now go back to the sign-in page, while the tab you changed the password in stays signed in
- Fix: other websites could show the web UI inside a frame; browsers now refuse to
- Fix: the subdomain for remote access to the web UI was not checked like other subdomains
- Fix: the web UI offered to restart the tunnel it was reached through, which cut off your own connection; the button is gone, and such a restart is refused

## 0.1.3

- Fix: buttons and menu entries in the web UI sometimes needed a second click while tunnels were busy
- Fix: a tunnel's log history did not load if a live log line had arrived before the Logs tab was opened
- The README shows a short demo of the web UI

## 0.1.2

- Fix: signing in to the web UI through remote access (self-expose) was refused as a cross-site request, and so was every change made after signing in remotely
- The sign-in page no longer shows the first-password hint for unrelated errors
- New `TUINNEL_CLOUDFLARED` setting to use an already installed `cloudflared` instead of a downloaded copy; `doctor` now reports the `cloudflared` that is actually used

## 0.1.1

- Releases are built and published by GitHub Actions with npm provenance, and go live after approval on npm
- Tests run on Linux and macOS for every change, and are more reliable on slower machines
- No changes to how tuinnel-plus behaves

## 0.1.0

First release of tuinnel-plus, based on [tuinnel](https://github.com/NickDunas/tuinnel) by Nick Dunas.

- Background service (`tuinnel-plus serve`) that owns all tunnels; the terminal dashboard and CLI talk to it, so tunnels keep running after you close them
- Web UI with live status, logs and metrics, password-protected, with light/dark theme
- Optional remote access to the web UI through its own Cloudflare tunnel (`tuinnel-plus expose`)
- macOS login item (`tuinnel-plus service install`)
- Terminal dashboard: log filter and scrolling, tunnel search, command palette (Ctrl+K)
- `TUINNEL_HOME` to keep a completely separate state directory
- `remove` deletes the tunnel's DNS record and Cloudflare tunnel, not just the local entry
