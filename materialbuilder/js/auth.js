// Access to the API of server.py.
//
// Single user: server.py prints an address like http://localhost:8765/#token=... . The fragment (#...) is never sent over the
// network; it is read here, kept in sessionStorage (this tab only) and removed from the address bar. The token goes only to this
// server, in the X-MB-Token header: never in a URL, never to another site.
//
// Multi-user (server.py --multi-user): the session is an HttpOnly cookie the page cannot read; the server also gives the page a
// request token (CSRF), kept here like the access token and sent in X-MB-Token. A setup link (#invite=...) is read the same way.
const KEY = 'mb-token';

export let INVITE = null;
(function capture() {
  const m = location.hash.match(/(?:^#|&)token=([A-Za-z0-9_-]{40,})/);
  if (m) sessionStorage.setItem(KEY, m[1]);
  const inv = location.hash.match(/(?:^#|&)invite=([A-Za-z0-9_-]{40,})/);
  if (inv) INVITE = inv[1];
  if (m || inv) history.replaceState(null, '', location.pathname + location.search);
})();

export const hasToken = () => !!sessionStorage.getItem(KEY);

export let LOCKED = ['localhost', '127.0.0.1'].includes(location.hostname)
  ? 'The calculation and database services are locked: open the address that server.py printed in its terminal (it contains your access token).'
  // a hosted copy (GitHub Pages, the web app on an iPad): server.py answers only on the computer it runs on
  : 'Calculations and workflows run through server.py on your own computer: open the address it prints, in a browser on that computer. This copy builds, views and analyses structures and searches the open databases.';

/** fetch() for this server's API only; adds the token. */
export function apiFetch(url, opts = {}) {
  const u = new URL(url, document.baseURI);
  if (u.origin !== location.origin) throw new Error('apiFetch only talks to this server');
  const headers = new Headers(opts.headers || {});
  headers.set('X-MB-Token', sessionStorage.getItem(KEY) || '');
  return fetch(u.href, { ...opts, headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
}

/** Who is using the page, asked once before the rest of the app starts:
 *  {mode: 'static'} (no server: GitHub Pages, offline), {mode: 'single'} (server.py with its access token),
 *  {mode: 'multi', user} (signed in) or {mode: 'multi', user: null} (sign in first). */
export const SESSION = await (async () => {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await apiFetch(new URL('api/auth/me', document.baseURI).href, { signal: ctl.signal });
    if (!r.headers.get('x-mb-proxy')) return { mode: 'static' };
    const data = await r.json().catch(() => ({}));
    if (data.mode === 'multi') {
      if (r.ok && data.csrf) {
        sessionStorage.setItem(KEY, data.csrf);
        return { mode: 'multi', user: data };
      }
      sessionStorage.removeItem(KEY);
      LOCKED = 'Sign in to run calculations and workflows.';
      return { mode: 'multi', user: null };
    }
    return { mode: 'single', locked: !r.ok || !!data.locked };
  } catch {
    return { mode: 'static' };
  } finally {
    clearTimeout(timer);
  }
})();
