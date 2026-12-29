---
id: x25519-hater
type: goal-and-requirements
status: draft
title: x25519-hater — block sites that negotiate classical key exchange
tags: [product, scope, browser-extension, tls, post-quantum]
---
# x25519-hater

## Goal

x25519-hater is an extension for Brave and Chrome that refuses to show a page when the TLS connection behind it negotiated a key exchange that is not post-quantum safe, with plain X25519 as the case that matters in practice. It is for one person, the author, who browses in Brave, and sometimes Chrome, and wants "harvest now, decrypt later" exposure to be visible and opt-in rather than silent. A popup lets them whitelist the current site and see and edit the whitelist. The extension is plain JavaScript with no dependencies and no build step, and loads unpacked directly from the repository directory. One directory serves both browsers; nothing in it is specific to either.

## How a Chromium extension learns the key-exchange group

The whole product depends on one fact the browser must reveal: the key-exchange group of the connection a response arrived on. Chromium's `webRequest` API does not expose it. The Chrome DevTools Protocol does: once an extension attaches to a tab with `chrome.debugger` and enables the `Network` domain, every `Network.responseReceived` event carries `response.securityDetails.keyExchangeGroup`, for example `X25519`, `X25519MLKEM768` or `P-256`. `chrome.debugger` is an ordinary extension API that Brave and Chrome both inherit from Chromium, so this stays pure JavaScript and the same code runs unchanged in both.

!control select target-browser
- Brave (desktop), through `chrome.debugger` — the browser the author uses; DevTools Protocol events report the group in pure JS
= Brave and Chrome from the same unpacked directory — the same code runs in both, worth listing if Chrome is also used
- Brave with a native-messaging helper that probes each host — no debugger bar, at the cost of a non-JS dependency and a separate handshake that may differ from the browser's

The price of the debugger route is that the verdict arrives with the response, not before it. The extension cannot hold a response back; it can only stop the load and replace the tab's page once the response headers are seen. A classical page can therefore appear for a moment before the block page takes over.

!control select enforcement-timing
= Replace the tab on `Network.responseReceived` — proven event ordering, at the cost of a possible brief flash of the page
- Pause document responses with the `Fetch` domain and release them after the verdict — no flash, but depends on `securityDetails` being available while the response is paused, which is unverified
- Only mark the toolbar badge red and never navigate away — no interference with browsing, for someone who wants a warning rather than a block

!control select manifest-version
= Manifest V3 — the only version current Brave and Chrome load
- Manifest V2 — the older format with blocking `webRequest`, which current Brave and Chrome no longer load

> [!WARNING]
> While the extension is attached to a tab, the browser shows a bar reading that the extension "started debugging this browser". Clicking "Cancel" on that bar detaches the extension from every tab, and nothing is blocked until it reattaches. The bar disappears only when the browser is launched with `--silent-debugger-extension-api`.

!control select debugger-infobar
= Accept the bar — both browsers are launched normally and nothing outside the extension changes
- Launch Brave and Chrome with `--silent-debugger-extension-api` — no bar, but every launch of either must carry the flag, and the flag silences it for every extension

## What counts as safe

A group is safe when it contains a post-quantum KEM. Chromium reports hybrid groups by names containing `MLKEM` or `Kyber` (`X25519MLKEM768`, the older `X25519Kyber768Draft00`). A hybrid such as X25519MLKEM768 contains X25519 and is still safe, because breaking it needs both halves broken. Everything else (`X25519`, `P-256`, `P-384`, `P-521`) is classical.

!control select block-policy
= Block every classical group — the stated reason is post-quantum safety, and P-256 is exactly as exposed as X25519
- Block only plain `X25519` — matches the literal request and blocks fewer sites
- Block only groups named on an editable denylist — for someone who wants to tune it per group

The verdict is computed by one pure function, `isPostQuantum(keyExchangeGroup)`, which matches the PQ substrings case-insensitively. Groups it has never seen count as classical, so a future rename fails closed rather than open.

Some HTTPS loads carry no group: pages restored from the back/forward cache, service-worker responses, responses whose `securityDetails` is absent, and the first load in a tab the debugger could not attach to in time (a tab opened on `brave://newtab` or `chrome://newtab`). For those the extension first uses the verdict it last observed for the same scheme and host in this browser session; failing that it reloads the page once, bypassing the cache, to observe the group; only then does the policy below apply.

!control select missing-group
= Allow, and show "unknown" in the popup — cache hits are frequent, and blocking them would make browsing unusable
- Block — strictly fail closed, for someone who prefers false positives to any unverified page

!control select plain-http
= Block plain `http://` top-level navigations except localhost — local development sites do not expose traffic to the network
- Allow — HTTP is out of the extension's stated concern, and Brave's HTTPS upgrading and Chrome's HTTPS-First mode already cover most of it

## Shape of the system

Four parts share the extension runtime: a service worker that attaches the debugger to tabs, judges responses and owns all state; a block page shown in place of a refused site; a popup; and `chrome.storage.local` holding the whitelist.

```mermaid
flowchart LR
  subgraph Browser[Brave or Chrome]
    TAB[Tab renderer]
    SW[background.js<br/>service worker]
    BLK[blocked.html]
    POP[popup.html]
    ST[(storage.local<br/>whitelist)]
    SS[(storage.session<br/>per-tab verdicts)]
  end
  SW -- debugger.attach, Network.enable --> TAB
  TAB -- Network.responseReceived --> SW
  SW -- Page.stopLoading, tabs.update --> BLK
  SW -- read on start, onChanged --> ST
  SW -- write --> SS
  POP -- runtime.sendMessage --> SW
  BLK -- runtime.sendMessage --> SW
  SW -- write --> ST
```

The path of one navigation:

```mermaid
sequenceDiagram
  participant T as Tab (DevTools Protocol)
  participant B as background.js
  participant W as Whitelist (in memory)
  T->>B: Network.responseReceived {type: Document, frameId, response.securityDetails}
  B->>B: main frame? (frameId == tab's top frame)
  alt not main frame
    B->>B: ignore
  else main frame
    B->>W: host whitelisted?
    alt whitelisted
      B->>B: record {host, group, "whitelisted"}
    else post-quantum or group missing
      B->>B: record {host, group or "unknown", verdict}
    else classical
      B->>B: record {host, group, "classical"}
      B->>T: Page.stopLoading
      B->>T: tabs.update(blocked.html?url=…&group=…)
    end
  end
```

The service worker attaches to every `http`/`https` tab: to existing tabs at startup, and to others on `webNavigation.onBeforeNavigate` and `webNavigation.onCommitted` of a top-level `http`/`https` navigation. On each attach it sends `Network.enable` and reads the top frame id from `Page.getFrameTree`. On `debugger.onDetach` it drops the tab from its attached set and, when the reason is `canceled_by_user`, sets the toolbar badge to "OFF" until the user re-enables protection from the popup. Tabs it cannot attach to (`brave://` and `chrome://` pages, the extension's own pages, the Chrome Web Store, tabs with DevTools open) are reported as "not inspected" in the popup.

!control select attach-scope
= Every `http`/`https` tab automatically — no page escapes inspection by being opened in an unattended tab
- Only tabs where the user switches protection on from the popup — limits the debugger bar and overhead to chosen tabs, and leaves the rest unchecked

An active debugger session keeps the MV3 service worker alive, but the worker can still restart. It reloads the whitelist from `storage.local` on start, keeps per-tab verdicts in `storage.session` so the popup survives a restart, and reattaches to all tabs.

!control multi inspected-request-types
[x] Main-frame documents — the page the user navigated to; refusing it is the core feature
[ ] Sub-frame documents — an iframe is a separate connection that can leak data, but a debugger cannot redirect just one frame, so blocking it means tearing down the whole tab
[ ] Subresources (scripts, images, XHR, fetch) — closes the gap where a PQ page pulls data from a classical CDN, at the cost of breaking many pages in ways that are hard to see
[ ] WebSocket — add if the user relies on real-time apps whose socket hosts differ from the page host

Only main-frame documents are judged by default, so a whitelisted or PQ-safe page can still embed frames and load resources over classical TLS. The popup does not claim otherwise.

## Whitelist

The whitelist is a set of hostnames. A navigation is allowed when its exact host is on it.

!control select whitelist-key
= Exact hostname — whitelisting `news.example.com` does not silently whitelist `mail.example.com`
- Registrable domain (eTLD+1) — one click covers a site's many subdomains, but needs a public-suffix list the extension would have to ship
- Origin (scheme, host, port) — strictest, and rarely different from hostname in practice

!control select whitelist-storage
= `chrome.storage.local` — stays on this machine and survives browser restarts and extension reloads
- `chrome.storage.sync` — follows the user across installs of the same browser where sync carries extension data

An unpacked extension's ID is derived from its directory path, and its storage is keyed by that ID. Loading from the same repository directory keeps the whitelist; moving the directory starts with an empty one unless the manifest pins a `key`. Brave and Chrome each keep their own storage, so the two browsers hold separate whitelists; whitelisting a site in one does not whitelist it in the other.

## Popup and block page

The popup opens from the toolbar button and shows, top to bottom:

1. The current tab's host, the reported group (or "unknown", or "not inspected"), and a verdict badge: post-quantum, classical, or whitelisted.
2. A "Whitelist this site" button when the host is not whitelisted, or "Remove from whitelist" when it is.
3. A "Protection is off — turn back on" button, shown only after the debugger bar was cancelled.
4. The whitelist contents, sorted, each entry with a remove button.

The block page replaces a refused top-level page. It names the host and the group that was negotiated, and offers "Whitelist and continue", which adds the host and navigates the tab to the original URL, and "Go back".

!control multi whitelist-entry-points
[x] Popup "Whitelist this site" — the requested control, usable from any tab
[x] Block page "Whitelist and continue" — the moment of refusal is when the user decides
[ ] Options page with manual add and import/export — worth it once the list is long enough to want backup or bulk edits
[ ] Context menu on links — for whitelisting a destination before visiting it

!control select popup-ui
= Plain HTML, CSS and DOM APIs — no dependency and no build step, as required
- A tiny hand-written templating helper — fewer lines once the popup grows past two views

## Repository layout and running it

The repository root is the extension root. Nothing is generated; the files on disk are the files both browsers load. Scripts are ES modules, so `verdict.js` is imported by the service worker, the popup and the block page without bundling.

```text
x25519-hater/
  manifest.json
  background.js        debugger attach/detach, verdicts, whitelist cache, message handler
  verdict.js           isPostQuantum(group) and host helpers, shared by all pages
  popup.html  popup.js  popup.css
  blocked.html  blocked.js
  icons/  icon-16.png  icon-48.png  icon-128.png
  README.md
  LICENSE              Apache License 2.0
  BLUEPRINT.md
```

The manifest, in outline:

```json
{
  "manifest_version": 3,
  "name": "x25519-hater",
  "version": "0.0.1",
  "permissions": ["debugger", "tabs", "storage", "webNavigation"],
  "background": { "service_worker": "background.js", "type": "module" },
  "action": { "default_popup": "popup.html", "default_icon": "icons/icon-48.png" }
}
```

!control select load-method
= `brave://extensions` or `chrome://extensions` → Developer mode → Load unpacked → pick the repo directory — works on release builds of both with nothing installed and persists across restarts
- Packing a `.crx` from the extensions page — a single file to hand to another machine, at the cost of re-packing after every change

Versions are plain git tags `X.Y.Z`, with no `v` prefix, matching `version` in `manifest.json`; there is no CI and no release artifact. To install a version, download GitHub's source zip for its tag (`https://github.com/CommanderTvis/x25519-hater/archive/refs/tags/X.Y.Z.zip`), unzip it, and load the folder the same way as the repository directory.

Steps to run:

- [ ] Open `brave://extensions` (or `chrome://extensions` in Chrome) and turn on "Developer mode".
- [ ] Click "Load unpacked" and select the repository directory. Repeat in the other browser to use both.
- [ ] After editing a file, click the reload arrow on the extension's card in each browser that has it loaded.
- [ ] Open the service worker's console from the card's "service worker" link to see each verdict logged.

> [!IMPORTANT]
> Brave and Chrome only offer `X25519MLKEM768` while post-quantum key agreement is enabled, which is the default in current releases (search for "ML-KEM" on `brave://flags` or `chrome://flags`). If it is off, every site negotiates a classical group and every site is blocked. Check the flag before concluding the extension is wrong.

## Verification

There are no automated tests and no test tooling, so the repository stays free of anything but the extension itself. Behaviour is checked by hand:

- [ ] A site known to negotiate X25519MLKEM768 (for example `https://pq.cloudflareresearch.com`) loads, and the popup shows a post-quantum verdict.
- [ ] A site that negotiates plain X25519 is replaced by the block page naming `X25519`.
- [ ] "Whitelist and continue" loads the site, and the popup shows it as whitelisted and lists it.
- [ ] Removing it in the popup makes the next navigation blocked again.
- [ ] Cancelling the debugger bar shows "OFF" on the badge, and the popup button restores protection.
- [ ] The whitelist survives reloading the extension and restarting the browser.
- [ ] Each check above passes in both Brave and Chrome.

## Decisions

The decisions are recorded in the control blocks above. The ones that shape everything else:

| Decision | Choice | What it buys |
| --- | --- | --- |
| Browser | Brave and Chrome, one unpacked directory, via `chrome.debugger` | Works in both browsers with the same pure JS |
| Enforcement | Replace tab on response | Reliable event ordering; a brief flash is possible |
| Manifest | V3 | The only version both browsers load |
| Policy | Block all classical groups | Consistency with the post-quantum reason for the extension |
| Unknown group | Allow, label "unknown" | Usable browsing across cache hits |
| Whitelist key | Exact hostname | No silent widening to sibling subdomains |
| Loading | Load unpacked from repo | No build, no packing, no toolchain |

## Invariants

- The project is licensed under the Apache License 2.0; any file added to it is compatible with that license.
- The repository directory loads as-is: no build step, no generated files, no `node_modules`, no third-party code.
- The code uses only APIs common to Brave and Chrome; nothing branches on which browser it runs in.
- The extension never sends anything over the network itself. It reads response metadata the browser already has.
- A top-level page whose response reported a classical group, on a host other than `127.0.0.1` and not on the whitelist, is stopped and replaced by the block page as soon as the response is seen.
- Plain HTTP is blocked except on `localhost`, its subdomains, and `127.0.0.1`.
- The whitelist changes only through an explicit user action in the popup or on the block page.
- `isPostQuantum` treats any group it does not recognise as classical.
- When the extension is not inspecting a tab, the popup says so; it never shows a verdict it did not observe.
- The extension sends only `Network.enable`, `Page.getFrameTree`, `Page.stopLoading` and `Page.reload` through the debugger. It never reads page content, cookies or request bodies.

## Out of scope

- Chrome Web Store distribution, other Chromium browsers (they may work, but are not checked), Safari and mobile browsers.
- Sharing one whitelist between Brave and Chrome.
- Blocking before any byte of the page reaches the renderer.
- Checking certificate signature algorithms. Post-quantum signatures protect against active attacks later; the harvest-now risk is in key exchange.
- Probing hosts independently of the browser's own connection, or any native helper.
- Syncing the whitelist across devices.
