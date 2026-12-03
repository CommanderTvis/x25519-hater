import { hostOf } from './verdict.js';

const $ = (id) => document.getElementById(id);
const BLOCK_PAGE = chrome.runtime.getURL('blocked.html');
const send = (msg) => chrome.runtime.sendMessage(msg);

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
// On the block page, the site in question is the one that was refused.
const pageUrl = tab?.url?.startsWith(BLOCK_PAGE) ? new URL(tab.url).searchParams.get('url') : tab?.url;
const host = hostOf(pageUrl ?? '');

async function render() {
  const state = await send({ type: 'getState', tabId: tab?.id });
  const rec = state.verdict && state.verdict.host === host ? state.verdict : null;
  const whitelisted = host && state.whitelist.includes(host);

  $('host').textContent = host ?? 'No web page in this tab';
  const badge = $('badge');
  const label = !host ? 'not a web page'
    : whitelisted ? 'whitelisted'
    : rec ? rec.verdict
    : state.inspected ? 'unknown' : 'not inspected';
  badge.textContent = label;
  badge.className = 'badge ' + label.replace(' ', '-');
  $('group').textContent = rec ? (rec.group || (rec.verdict === 'plaintext' ? 'no TLS' : 'no group reported')) : '';

  const note = $('note');
  note.hidden = !(rec?.remembered);
  note.textContent = 'No group was reported for this load; showing what this host negotiated earlier in the session.';

  const toggle = $('toggle');
  toggle.hidden = !host;
  toggle.textContent = whitelisted ? 'Remove from whitelist' : 'Whitelist this site';
  toggle.onclick = async () => {
    await send({ type: whitelisted ? 'whitelistRemove' : 'whitelistAdd', host });
    render();
  };

  $('off').hidden = !state.protectionOff;

  const list = $('list');
  list.replaceChildren(...state.whitelist.map((h) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = h;
    const remove = document.createElement('button');
    remove.textContent = '✕';
    remove.title = 'Remove ' + h;
    remove.onclick = async () => { await send({ type: 'whitelistRemove', host: h }); render(); };
    li.append(name, remove);
    return li;
  }));
  $('empty').hidden = state.whitelist.length > 0;
}

$('enable').onclick = async () => { await send({ type: 'enableProtection' }); render(); };
render();
