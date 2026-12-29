// Pure helpers shared by the service worker, the popup and the block page.

// Hybrid post-quantum groups as Chromium names them: X25519MLKEM768,
// the older X25519Kyber768Draft00, and any future ML-KEM / Kyber variant.
const PQ_PATTERN = /ml-?kem|kyber/i;

/** True when the key-exchange group contains a post-quantum KEM. Unknown names are classical. */
export function isPostQuantum(group) {
  return typeof group === 'string' && PQ_PATTERN.test(group);
}

/** Hostname of an http(s) URL, or null for anything else (brave://, chrome-extension://, garbage). */
export function hostOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname : null;
  } catch {
    return null;
  }
}

/**
 * Verdict for one top-level response.
 *   plaintext    - http://, no TLS at all
 *   unknown      - https, but the browser reported no group (cache, service worker)
 *   post-quantum - the group contains ML-KEM / Kyber
 *   classical    - any other group, X25519 included
 */
export function verdictFor(url, group) {
  if (new URL(url).protocol === 'http:') return 'plaintext';
  if (!group) return 'unknown';
  return isPostQuantum(group) ? 'post-quantum' : 'classical';
}

/** Verdicts that get a non-whitelisted page replaced by the block page. */
export function isBlocking(verdict, url) {
  const host = hostOf(url)?.replace(/\.$/, '');
  if (host === '127.0.0.1') return false;
  if (verdict === 'classical') return true;
  if (verdict !== 'plaintext') return false;
  return host !== 'localhost' && !host?.endsWith('.localhost');
}
