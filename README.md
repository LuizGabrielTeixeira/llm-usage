# llm-usage

[![XERJ Corpus Hub contributor](https://hub.xerj.org/contributors/LuizGabrielTeixeira/badge.svg)](https://hub.xerj.org/contributors/LuizGabrielTeixeira)

A GNOME Shell extension that shows your AI subscription usage in the top panel — one place to watch quotas from **OpenAI Codex**, **Google Antigravity**, **GitHub Copilot**, **Mistral** (including the student plans) and **Claude**.

Click the panel indicator for the full breakdown, scroll the mouse wheel over it to switch providers, or pick one from the **Provider** submenu.

> Fork of [kevinpita/codex-usage-extension](https://github.com/kevinpita/codex-usage-extension) (MIT), itself a fork of [Haletran/claude-usage-extension](https://github.com/Haletran/claude-usage-extension) (MIT). Menu/UI inspired by ClaudeCodeUsage (GPL) — **no GPL code or assets were copied**.

---

## Features

- Five panel display modes: ring only, ring + percentage, percentage only, progress bar only, or bar + percentage (with an optional provider icon)
- Per-provider sections with every quota window (e.g. Antigravity shows all its quota groups and both the weekly and 5-hour windows)
- Request counters where the plan is metered by requests (Copilot Premium Interactions: `4 / 200 requests`)
- Euro-denominated monthly pools for Mistral (`€5.00 / €50.00`)
- Reset countdowns per window
- Local quota-reset notifications with each provider's icon, kept in the notification list until dismissed (including resets missed while offline). Early renewals are inferred when usage drops and the next reset advances; a date correction alone stays silent. First observations only establish a baseline.
- Mouse-wheel cycling between providers (like GNOME workspace switching)
- Provider submenu with checkmark on the active provider
- Provider icons (drop your own in `icons/`)
- Manual refresh + auto-refresh interval
- Proxy support

## Providers

| Provider | Source | Requirements |
|---|---|---|
| **Codex** | `chatgpt.com` backend (`wham/usage`), reads the local Codex CLI session (`~/.codex/auth.json`) | [Codex CLI](https://developers.openai.com/codex/cli/) signed in |
| **Antigravity** | `agy` CLI usage report in JSON print mode (`agy -p /usage --output-format json`) | Antigravity CLI (`agy`) ≥ 1.1.11, signed in |
| **Copilot** | GitHub Copilot user quota endpoint (`api.github.com/copilot_internal/user`) using your GitHub CLI token | [GitHub CLI](https://cli.github.com/) (`gh`) signed in |
| **Mistral** | `admin.mistral.ai/subscription` page, fetched with your existing Firefox session (opt-in) | Firefox signed in to admin.mistral.ai |
| **Claude** | `api.anthropic.com/api/oauth/usage` via Claude Code OAuth (`~/.claude/.credentials.json`), or `claude.ai/api/organizations/{id}/usage` via Firefox session (opt-in) | Claude Code signed in, or Firefox signed in to claude.ai |

Codex, Antigravity and Copilot are read-only public/user endpoints; nothing is ever posted anywhere.

Antigravity auto-refresh is off by default: `agy` may start browser-based sign-in when its own session is missing, and this extension runs it without a visible terminal. Sign in by running `agy` in a terminal, then click **Refresh** in the extension. Turn on **Automatically refresh Antigravity** in Settings only after confirming the CLI session persists. The extension reads the CLI's session but cannot extend its lifetime or repair the CLI's credential storage.

### The Mistral & Claude Firefox option (why it is opt-in)

Mistral's official usage API (Admin API) is **Enterprise-only** — a Pro Student key (or any standard API key) cannot read usage, and the numbers only exist in the web console. Similarly, for Claude users who sign in via Firefox at `claude.ai` rather than the Claude Code CLI (`~/.claude/.credentials.json`), usage is only exposed on the web session endpoint. This extension handles both cleanly in an opt-in way:

1. The bundled Python helpers (`tools/mistral_web.py` and `tools/claude_web.py`, using `tools/firefox_cookies.py`) copy your Firefox `cookies.sqlite` to a private temp directory (mode `0600`, deleted right after reading — it lives for about a second).
2. Each helper reads only its site's session cookie **in memory only** (`admin.mistral.ai` or `claude.ai`) and performs a read-only GET (`admin.mistral.ai/subscription` HTML for Mistral, `claude.ai/api/organizations/{id}/usage` JSON for Claude).
3. Normalized usage windows are returned as sanitized JSON (percentages, amounts, reset timestamps only — never cookies, tokens or organization IDs).

The cookie is **never** stored, logged or written to GSettings. If you don't want any browser reading, leave the toggle off — Mistral shows an honest unavailable/blocked hint, and Claude uses Claude Code OAuth when signed in (showing an actionable sign-in hint otherwise).

Supported for the automatic fetch: native/Flatpak/Snap Firefox, Zen and LibreWolf. Chromium-family browsers encrypt their cookies and are not supported (the extension shows a clear sign-in state there).

## Privacy & security

- **No credentials are ever stored.** Codex, Claude OAuth, and Copilot tokens are read from the CLIs you already trust (`~/.codex/auth.json`, `~/.claude/.credentials.json`, `gh auth token`) and used in memory for a single request.
- **Firefox session cookies** (Mistral and Claude opt-in) live in memory for one request and are then discarded; the temporary copy of `cookies.sqlite` is `chmod 0600`, in a private temp dir, deleted immediately after reading (see above).
- **GSettings contains no secrets** — UI preferences, opt-in toggles, and reset-notification baselines (reset dates, percentages and delivery markers). No monetary or request amounts are stored.
- The GNOME indicator sends usage requests to the configured providers. The optional T3 bridge also makes normalized quota information available through a local HTTP endpoint.
- Errors are honest and actionable: signed out, quota page changed, provider disabled — each with advice on how to fix it.

## Requirements

- GNOME Shell **46–50** — developed and tested on 50.1; 46–49 are declared from the APIs used, not from a per-version run. CI cannot prove a Shell version, so treat a local check as the last word.
- `python3` (only for the opt-in Mistral/Claude Firefox fetches; stdlib only, no pip packages)
- Per provider: `codex`, `claude`, `agy` and/or `gh` CLIs signed in (all optional — each provider can be toggled off in preferences)

## Install

Run `./install` from the checkout. It builds the ZIP, unpacks it next to the other extensions, compiles the settings schema and swaps the directory with a rename, keeping the previous tree in `~/.local/share/llm-usage-backup-<timestamp>`. The running Shell keeps the module it already loaded, so the new code starts at your next login — `./install` never ends your session.

Installing the ZIP directly also works: `gnome-extensions install --force dist/*.shell-extension.zip` compiles the schema itself. Enable **LLM Usage** in Extensions; if it was already enabled it stays enabled.

To build the distributable on its own, run `./pack` (add `--stage-only DIR` for the unpacked runtime tree CI inspects). The ZIP appears in `dist/`. The build stages the runtime modules, provider icons, browser helpers, schema and license. Repository metadata, screenshots, tests, private files and the optional T3 bridge stay outside the ZIP.

## Use your subscriptions in T3 Code (optional)

The bridge lets **T3 Code’s Limits view** display the same subscription windows as the GNOME indicator. Use it when you want Codex, Antigravity, GitHub Copilot, Mistral and Claude quotas in one HTTP source. It runs under your desktop user on the machine hosting the T3 backend and works while the panel is inactive.

1. From this checkout, compile the settings schema and start the bridge:

   ```bash
   glib-compile-schemas --strict schemas
   gjs -m contrib/t3/bridge.js
   ```

2. In T3 Code’s usage limit source settings, add an **HTTP** source named **LLM Usage**. Set its URL to `http://127.0.0.1:3765/quota` and enable it. T3 reads the version 1 JSON response from that address. Use the numeric loopback address exactly as shown.
3. Open **Limits** in T3 Code. Each available provider has its own entry. Amounts and request counts appear in the window labels. An unavailable provider is omitted. An unused allowance with a reported total remains visible.

The HTTP service reads the extension’s provider switches, Firefox permissions, proxy and model-specific limit setting. Browser access for Mistral and Claude requires the corresponding **Fetch from Firefox session** switch.

Antigravity needs no extra switch here. The `agy` CLI and T3 Code share one Google session, so when T3 has the provider authenticated the bridge polls it with that same session — there is nothing left to connect. The bridge only falls back to **Automatically refresh Antigravity** when T3 has no cache at all (the app is not installed, or Antigravity was never used there), and it never runs `agy` when T3 reports the provider as signed out, because a print-mode run could open a browser to sign in.

A provider that cannot be read keeps its last good reading for up to an hour, with the age in the account heading (`Antigravity · 12 min ago`). Past that the block goes away, since numbers from another window would mislead. `GET /health` reports per provider the state, the reason and the age of the last good reading.

`GET /quota` serves account labels, quota windows, percentages and known reset times. The default refresh interval is about 90 seconds (`--ttl SECONDS`); Antigravity is polled at most once every five minutes, as its windows last hours. Use `--port PORT` to change the listener and update the URL in T3. The endpoint is readable by local processes. Keep it on loopback. Ctrl+C stops the foreground service.

For a one-time read in the terminal, run `gjs -m contrib/t3/bridge.js --json`. Like clicking **Refresh**, this also queries Antigravity when the provider is enabled. To run at login, see the [user service instructions](contrib/t3/README.md).

## Uninstall

```bash
rm -rf ~/.local/share/gnome-shell/extensions/llm-usage@LuizGabrielTeixeira
# log out and back in
```

## Testing

```bash
python3 -m unittest discover -s tests -v   # full suite (JS contract + smoke suites run via gjs)
gjs -m tests/js/run.js                     # contract/normalization suite
glib-compile-schemas --strict schemas      # for tools outside GNOME Shell
gjs -m tools/validate-sources.js           # real one-shot fetch of all enabled providers, sanitized output
```

`validate-sources.js` exercises the exact same coordinator path the Shell uses. It prints statuses and percentages only — never tokens or cookies.

## Check changes before pushing

Install Gitleaks v8, then run `git config --local core.hooksPath .githooks` in your clone. The pre-push hook checks the outgoing commit history for common credential patterns, browser databases, private configuration and generated bundles. Findings are redacted. Review the diff and any new images or binary files as well.

## Translations

Panel and preferences strings go through `gettext`, with the `llm-usage` domain declared in `metadata.json`. `po/POTFILES.in` lists the files that carry translatable strings.

To add a language, install gettext and run:

```bash
xgettext --from-code=UTF-8 --keyword=_ --output=po/llm-usage.pot $(cat po/POTFILES.in)
cp po/llm-usage.pot po/pt_PT.po      # translate the msgstr lines
./pack   # msgfmt compiles locale/<lang>/LC_MESSAGES/llm-usage.mo
```

`./pack` compiles every `po/*.po` when `msgfmt` is available and skips translations otherwise, so a checkout without gettext still builds and stays in English. Provider window names (`Gemini Models — weekly`, `5-Hour`) and the advice strings emitted by `lib/` sources are data and stay English on purpose.

## Icons

Place `icons/<provider>.svg` or `icons/<provider>.png` (`codex`, `antigravity`, `copilot`, `mistral`, `claude`) to override the panel icon per provider — there is no extension-level fallback, so a provider without an icon simply shows no icon. Transparent PNG at 32px or a normal SVG works best; see `icons/README.md`.

## Showcase

Scroll the mouse wheel over the panel indicator to switch providers:

<p align="center">
  <img src="icons/content/scroll.gif" alt="Mouse-wheel cycling between providers on the GNOME top panel" width="642">
</p>

Click the indicator for the full breakdown — one menu per provider — or pick one from the **Provider** submenu:

<table>
  <tr>
    <td align="center"><img src="icons/content/codex.png" alt="Codex menu" width="280"></td>
    <td align="center"><img src="icons/content/antigravity.png" alt="Antigravity menu" width="280"></td>
    <td align="center"><img src="icons/content/copilot.png" alt="Copilot menu" width="280"></td>
  </tr>
  <tr>
    <td align="center"><b>Codex</b></td>
    <td align="center"><b>Antigravity</b></td>
    <td align="center"><b>Copilot</b></td>
  </tr>
  <tr>
    <td align="center"><img src="icons/content/mistral.png" alt="Mistral menu" width="280"></td>
    <td align="center"><img src="icons/content/provider-selection.png" alt="Provider submenu with a checkmark on the active provider" width="280"></td>
    <td align="center"><img src="icons/content/notify.png" alt="Quota-reset notifications with provider icons in the GNOME notification list" width="280"></td>
  </tr>
  <tr>
    <td align="center"><b>Mistral</b></td>
    <td align="center"><b>Provider submenu</b></td>
    <td align="center"><b>Reset notifications</b></td>
  </tr>
</table>


## Credits & license

- MIT — see [LICENSE](LICENSE). Copyright © 2026 Haletran, Kevin Pita, Luiz Gabriel Teixeira.
- Fork chain: [Haletran/claude-usage-extension](https://github.com/Haletran/claude-usage-extension) → [kevinpita/codex-usage-extension](https://github.com/kevinpita/codex-usage-extension) → **llm-usage**.
- Menu/UX inspiration: [ClaudeCodeUsage](https://github.com/dvdstelt/claude-code-usage) (GPL — used as inspiration only; no code or assets copied).

**Not affiliated** with OpenAI, Google, GitHub, Mistral or Anthropic. Provider names and the bundled icons are trademarks of their respective owners; the icons are minimal marks used only to identify each provider in the panel, with no affiliation claim. Replace them if a distribution requires different assets.
