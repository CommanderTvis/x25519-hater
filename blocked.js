import { hostOf } from './verdict.js';

const params = new URLSearchParams(location.search);
const url = params.get('url') ?? '';
const group = params.get('group') ?? '';
const verdict = params.get('verdict') ?? '';
const host = hostOf(url);

document.getElementById('host').textContent = host ?? '';
document.getElementById('url').textContent = url;

const reason = document.getElementById('reason');
if (verdict === 'plaintext') {
  reason.textContent = 'This page was served over plain HTTP, with no TLS at all.';
} else {
  const code = document.createElement('code');
  code.textContent = group || 'unknown';
  reason.append('The connection negotiated ', code, ', a key exchange that is not post-quantum safe. Traffic recorded today can be decrypted once a large quantum computer exists.');
}

const cont = document.getElementById('continue');
cont.hidden = !host;
cont.onclick = async () => {
  const res = await chrome.runtime.sendMessage({ type: 'whitelistAndContinue', url });
  if (res?.error) reason.textContent = res.error;
};
document.getElementById('back').onclick = () => history.back();
