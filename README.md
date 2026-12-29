# x25519-hater

A Chrome/Brave extension that refuses to show a page when its TLS connection negotiated a key exchange that is not post-quantum safe, such as plain X25519 or P-256. Hybrid groups like X25519MLKEM768 pass. Plain `http://` pages are blocked, except localhost development sites. The popup shows the current site's key-exchange group and lets you whitelist it.

Plain JS.

## Load it

Get the code by cloning this repository, or download the source zip of a tag, for example [0.0.1](https://github.com/CommanderTvis/x25519-hater/archive/refs/tags/0.0.1.zip), and unzip it.

1. Open `chrome://extensions` (or `brave://extensions` in Brave) and turn on Developer mode.
2. Click "Load unpacked" and select the folder.
3. After editing a file, click the reload arrow on the extension's card.

The extension reads the negotiated group through `chrome.debugger`, so the browser shows a bar saying the extension "started debugging this browser". Clicking "Cancel" on it turns protection off (the toolbar badge shows OFF) until you turn it back on from the popup.

Launching the browser with `--silent-debugger-extension-api` hides the bar.

## How it decides

| Negotiated group | Verdict | Result |
| --- | --- | --- |
| Contains ML-KEM or Kyber (`X25519MLKEM768`) | post-quantum | allowed |
| Anything else (`X25519`, `P-256`, unknown names) | classical | blocked, except `127.0.0.1` |
| No TLS (`http://`) | plaintext | blocked, except `localhost`, its subdomains, and `127.0.0.1` |
| None reported (cache, back/forward cache) | the host's last observed verdict this session, else one cache-bypassing reload, else unknown | unknown is allowed |

Whitelisted hostnames (exact match) and `127.0.0.1` are always allowed. Only top-level pages are judged; iframes and subresources are not.

A blocked page may show for a moment before the block page replaces it: the group is known only once the response arrives.
