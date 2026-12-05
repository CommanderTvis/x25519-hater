import { hostOf, isBlocking, verdictFor } from './verdict.js';

const PROTOCOL_VERSION = '1.3';
const BLOCK_PAGE = chrome.runtime.getURL('blocked.html');
// webNavigation.onCommitted and the debugger's Network events come from different
// sources; give the response event this long to land before treating it as missing.
const COMMIT_GRACE_MS = 300;

let whitelist = new Set();   // hostnames, mirrored from storage.local
let verdicts = {};           // tabId -> { url, host, group, verdict, remembered }
let knownGroups = {};        // "scheme//host" -> { group, verdict }, last observed this session
let protectionOff = false;   // true after the user cancelled the debugger bar

const attached = new Map();  // tabId -> { topFrameId }
const attaching = new Map(); // tabId -> Promise<boolean>
const nav = new Map();       // tabId -> { sawResponse, rechecked }

const ready = init();

async function init() {
  const local = await chrome.storage.local.get({ whitelist: [] });
  whitelist = new Set(local.whitelist);
  const session = await chrome.storage.session.get({ verdicts: {}, knownGroups: {}, protectionOff: false });
  verdicts = session.verdicts;
  knownGroups = session.knownGroups;
  protectionOff = session.protectionOff;
  await updateBadge();
  if (!protectionOff) attachAll().catch((e) => console.error('attachAll', e));
}

// ---- debugger sessions ------------------------------------------------------

const send = (tabId, method, params = {}) => chrome.debugger.sendCommand({ tabId }, method, params);

function attach(tabId) {
  if (protectionOff) return Promise.resolve(false);
  if (attached.has(tabId)) return Promise.resolve(true);
  if (!attaching.has(tabId)) {
    const p = doAttach(tabId).finally(() => attaching.delete(tabId));
    attaching.set(tabId, p);
  }
  return attaching.get(tabId);
}

async function doAttach(tabId) {
  try {
    await chrome.debugger.attach({ tabId }, PROTOCOL_VERSION);
  } catch (e) {
    // After a service-worker restart our earlier session may still be alive.
    if (!/already attached/i.test(String(e?.message))) return false;
  }
  attached.set(tabId, { topFrameId: null });
  try {
    await send(tabId, 'Network.enable');
    await refreshTopFrame(tabId);
    return true;
  } catch {
    attached.delete(tabId);
    return false;
  }
}

async function refreshTopFrame(tabId) {
  const state = attached.get(tabId);
  if (!state) return;
  const { frameTree } = await send(tabId, 'Page.getFrameTree');
  state.topFrameId = frameTree.frame.id;
}

async function attachAll() {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  await Promise.all(tabs.map((t) => attach(t.id)));
}

chrome.debugger.onDetach.addListener(async (source, reason) => {
  attached.delete(source.tabId);
  if (reason === 'canceled_by_user' && !protectionOff) {
    protectionOff = true;
    attached.clear();
    await chrome.storage.session.set({ protectionOff });
    await updateBadge();
  }
});

async function enableProtection() {
  protectionOff = false;
  await chrome.storage.session.set({ protectionOff });
  await updateBadge();
  attachAll().catch((e) => console.error('attachAll', e));
}

async function updateBadge() {
  await chrome.action.setBadgeBackgroundColor({ color: '#b3261e' });
  await chrome.action.setBadgeText({ text: protectionOff ? 'OFF' : '' });
}

// ---- verdicts -----------------------------------------------------------------

const groupKey = (url) => { const u = new URL(url); return u.protocol + '//' + u.hostname; };

async function remember(url, group, verdict) {
  knownGroups[groupKey(url)] = { group, verdict };
  await chrome.storage.session.set({ knownGroups });
}

async function record(tabId, rec) {
  verdicts[tabId] = rec;
  await chrome.storage.session.set({ verdicts });
}

async function decide(tabId, url, group, verdict, remembered = false) {
  const host = hostOf(url);
  await record(tabId, { url, host, group, verdict, remembered });
  if (!whitelist.has(host) && isBlocking(verdict, url)) await block(tabId, url, group, verdict);
}

async function block(tabId, url, group, verdict) {
  try { await send(tabId, 'Page.stopLoading'); } catch { /* not attached any more */ }
  const query = new URLSearchParams({ url, group, verdict });
  await chrome.tabs.update(tabId, { url: BLOCK_PAGE + '?' + query });
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method !== 'Network.responseReceived' || params.type !== 'Document') return;
  onDocumentResponse(source.tabId, params).catch((e) => console.error('response', e));
});

async function onDocumentResponse(tabId, params) {
  await ready;
  const state = attached.get(tabId);
  if (!state) return;
  if (params.frameId !== state.topFrameId) {
    await refreshTopFrame(tabId).catch(() => {});
    if (params.frameId !== state.topFrameId) return; // an iframe: not judged
  }
  const url = params.response.url;
  if (!hostOf(url)) return;
  const n = navState(tabId);
  n.sawResponse = true;
  n.rechecked = null;

  let group = params.response.securityDetails?.keyExchangeGroup || '';
  let verdict = verdictFor(url, group);
  let remembered = false;
  if (verdict === 'unknown') {
    const known = knownGroups[groupKey(url)];
    if (known) ({ group, verdict } = known), (remembered = true);
  } else {
    await remember(url, group, verdict);
  }
  console.log(verdict, group || '-', url);
  await decide(tabId, url, group, verdict, remembered);
}

// ---- navigations that produced no observable response ---------------------------------

const isTopFrame = (d) => d.frameId === 0 && d.documentLifecycle !== 'prerender';

function navState(tabId) {
  if (!nav.has(tabId)) nav.set(tabId, { sawResponse: false, rechecked: null });
  return nav.get(tabId);
}

chrome.webNavigation.onBeforeNavigate.addListener((d) => {
  if (!isTopFrame(d)) return;
  navState(d.tabId).sawResponse = false;
  if (hostOf(d.url)) ready.then(() => attach(d.tabId));
});

chrome.webNavigation.onCommitted.addListener((d) => {
  if (!isTopFrame(d) || !hostOf(d.url)) return;
  onCommit(d.tabId, d.url).catch((e) => console.error('commit', e));
});

// A page committed without a response we saw: the tab was attached too late (it came
// from brave://newtab, which cannot be debugged), or the page came from the back/forward
// cache. Use what this session already knows about the host, otherwise reload once
// bypassing the cache so the group can be observed.
async function onCommit(tabId, url) {
  await ready;
  if (!(await attach(tabId))) return;
  await new Promise((r) => setTimeout(r, COMMIT_GRACE_MS));
  const n = navState(tabId);
  if (n.sawResponse) return;

  const host = hostOf(url);
  if (new URL(url).protocol === 'http:') return decide(tabId, url, '', 'plaintext');
  const known = knownGroups[groupKey(url)];
  if (known) return decide(tabId, url, known.group, known.verdict, true);
  if (whitelist.has(host) || n.rechecked === url) return record(tabId, { url, host, group: '', verdict: 'unknown', remembered: false });
  n.rechecked = url;
  await send(tabId, 'Page.reload', { ignoreCache: true });
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  attached.delete(tabId);
  nav.delete(tabId);
  if (tabId in verdicts) {
    delete verdicts[tabId];
    await chrome.storage.session.set({ verdicts });
  }
});

// ---- whitelist and messages ---------------------------------------------------

async function saveWhitelist() {
  await chrome.storage.local.set({ whitelist: [...whitelist].sort() });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.whitelist) whitelist = new Set(changes.whitelist.newValue ?? []);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handleMessage(msg, sender).then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});

async function handleMessage(msg, sender) {
  await ready;
  switch (msg.type) {
    case 'getState':
      return {
        verdict: verdicts[msg.tabId] ?? null,
        inspected: attached.has(msg.tabId),
        protectionOff,
        whitelist: [...whitelist].sort(),
      };
    case 'whitelistAdd':
      whitelist.add(msg.host);
      await saveWhitelist();
      return { ok: true };
    case 'whitelistRemove':
      whitelist.delete(msg.host);
      await saveWhitelist();
      return { ok: true };
    case 'whitelistAndContinue': {
      const host = hostOf(msg.url);
      if (!host) throw new Error('not a web URL: ' + msg.url);
      whitelist.add(host);
      await saveWhitelist();
      await chrome.tabs.update(sender.tab.id, { url: msg.url });
      return { ok: true };
    }
    case 'enableProtection':
      await enableProtection();
      return { ok: true };
    default:
      throw new Error('unknown message ' + msg.type);
  }
}
