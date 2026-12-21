// Access token for the API of server.py.
//
// server.py prints an address like http://localhost:8765/#token=... . The fragment (#...) is never sent over the network;
// it is read here, kept in sessionStorage (this tab only) and removed from the address bar. The token goes only to this
// server, in the X-MB-Token header: never in a URL, never in a cookie, never to another site.
const KEY = 'mb-token';

(function capture() {
  const m = location.hash.match(/(?:^#|&)token=([A-Za-z0-9_-]{40,})/);
  if (m) {
    sessionStorage.setItem(KEY, m[1]);
    history.replaceState(null, '', location.pathname + location.search);
  }
})();

export const hasToken = () => !!sessionStorage.getItem(KEY);

export const LOCKED = ['localhost', '127.0.0.1'].includes(location.hostname)
  ? 'The calculation and database services are locked: open the address that server.py printed in its terminal (it contains your access token).'
  // a hosted copy (GitHub Pages, the web app on an iPad): server.py answers only on the computer it runs on
  : 'Calculations and workflows run through server.py on your own computer: open the address it prints, in a browser on that computer. This copy builds, views and analyses structures and searches the open databases.';

/** fetch() for this server's API only; adds the token. */
export function apiFetch(url, opts = {}) {
  const u = new URL(url, document.baseURI);
  if (u.origin !== location.origin) throw new Error('apiFetch only talks to this server');
  const headers = new Headers(opts.headers || {});
  headers.set('X-MB-Token', sessionStorage.getItem(KEY) || '');
  return fetch(u.href, { ...opts, headers, credentials: 'omit', cache: 'no-store', redirect: 'error' });
}
