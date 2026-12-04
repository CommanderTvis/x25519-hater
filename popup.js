import { hostOf } from './verdict.js';

const $ = (id) => document.getElementById(id);
const BLOCK_PAGE = chrome.runtime.getURL('blocked.html');
async function send(msg) {
  const response = await chrome.runtime.sendMessage(msg);
  if (response?.error) throw new Error(response.error);
  return response;
}

function showError(error) {
  const status = $('status');
  status.hidden = false;
  status.textContent = `Couldn't load extension state: ${error.message ?? error}`;
}

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
// On the block page, the site in question is the one that was refused.
const pageUrl = tab?.url?.startsWith(BLOCK_PAGE) ? new URL(tab.url).searchParams.get('url') : tab?.url;
const host = hostOf(pageUrl ?? '');

async function render() {
  $('status').textContent = 'Loading extension state…';
  try {
    const state = await send({ type: 'getState', tabId: tab?.id });
    if (!Array.isArray(state?.whitelist)) throw new Error('The background worker returned an invalid state.');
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
      try {
        await send({ type: whitelisted ? 'whitelistRemove' : 'whitelistAdd', host });
        await render();
      } catch (error) {
        showError(error);
      }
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
      remove.onclick = async () => {
        try {
          await send({ type: 'whitelistRemove', host: h });
          await render();
        } catch (error) {
          showError(error);
        }
      };
      li.append(name, remove);
      return li;
    }));
    $('empty').hidden = state.whitelist.length > 0;
    $('status').hidden = true;
  } catch (error) {
    showError(error);
  }
}

$('enable').onclick = async () => {
  try {
    await send({ type: 'enableProtection' });
    await render();
  } catch (error) {
    showError(error);
  }
};
render();
