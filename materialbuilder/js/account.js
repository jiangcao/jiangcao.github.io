// Accounts of the multi-user server (server.py --multi-user): sign-in, the setup page of an invitation, the account menu (my
// calculations, password, two-factor codes) and, for administrators, users, machines and the audit log.
import { apiFetch, SESSION, INVITE } from './auth.js';
import { qrSvg } from './qr.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = (t) => {
  if (!t) return '—';
  const s = Date.now() / 1000 - t;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : new Date(t * 1000).toLocaleDateString();
};
const dur = (s) => (s == null ? '—' : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

async function call(path, body) {
  const r = await apiFetch(`api/${path}`, body !== undefined ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `error ${r.status}`), { data, status: r.status });
  return data;
}

/** app: { modal(title, html, opts), closeModal(), toast(msg, kind), openWorkflow(id) } */
export function initAccount(app) {
  if (SESSION.mode !== 'multi') return;
  const user = SESSION.user;
  if (INVITE) return setupScreen(INVITE);
  if (!user) return loginScreen();
  accountButton(user);

  // ------------------------------------------------------------------ the account button and menu
  function accountButton(u) {
    const bar = document.querySelector('.top-actions');
    const wrap = document.createElement('div');
    wrap.className = 'menu account-menu';
    wrap.innerHTML = `<button class="menu-btn account-btn" title="Your account">
        <span class="avatar">${esc((u.display || u.username)[0].toUpperCase())}</span><span class="acct-name">${esc(u.display || u.username)}</span>${u.role === 'admin' ? '<span class="role-tag">admin</span>' : ''}</button>
      <div class="menu-pop" style="left:auto;right:0">
        <div class="menu-label">Signed in as ${esc(u.username)}</div>
        <button data-acct="jobs"><span>My calculations</span></button>
        <button data-acct="password"><span>Change password</span></button>
        <button data-acct="totp"><span>Two-factor codes</span><span class="sub">${u.totp ? 'on' : 'off'}</span></button>
        ${u.role === 'admin' ? '<hr /><button data-acct="admin"><span>Administration</span><span class="sub">users · machines</span></button>' : ''}
        <hr /><button data-acct="logout"><span>Sign out</span></button>
      </div>`;
    bar.insertBefore(wrap, bar.querySelector('[data-cmd="help"]'));
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-acct]');
      if (!b) return;
      wrap.classList.remove('open');
      ({ jobs: myJobs, password: passwordDialog, totp: totpDialog, admin: adminPanel, logout })[b.dataset.acct]();
    });
    if (u.role === 'admin' && u.recovery_left !== undefined && u.recovery_left < 3) {
      app.toast(`Only ${u.recovery_left} recovery codes left: turn two-factor codes off and on under Account to get new ones.`, 'error');
    }
  }

  async function logout() {
    try { await call('auth/logout', {}); } catch { /* signed out anyway */ }
    sessionStorage.removeItem('mb-token');
    location.reload();
  }

  // ------------------------------------------------------------------ my calculations
  function myJobs() {
    const m = app.modal('My calculations', '<div id="mj-body" class="muted">Loading…</div>', { wide: true });
    let timer = null;
    const load = async () => {
      if (!document.body.contains(m)) { clearInterval(timer); return; }
      try {
        const [jobs, wfs] = await Promise.all([call('solver/jobs'), call('workflows')]);
        const now = Date.now() / 1000;
        const rows = (jobs.jobs || []).slice().reverse().map((j) => `<tr><td class="mono">${esc(j.id)}</td><td>${esc(j.task)}</td><td>${esc(j.backend)}</td>
          <td>${esc(j.host)}</td><td>${esc(j.formula || `${j.atoms} atoms`)}</td><td><span class="st st-${esc(j.status)}">${esc(j.status)}</span></td>
          <td class="mono">${dur(j.started ? (j.finished || now) - j.started : null)}</td><td class="mono">${j.energy != null ? j.energy.toFixed(5) : esc((j.error || '').slice(0, 40))}</td>
          <td>${['queued', 'running'].includes(j.status) ? `<button class="chip-btn" data-cancel="${esc(j.id)}">Cancel</button>` : ''}</td></tr>`).join('');
        const wrows = (wfs.workflows || []).map((w) => `<tr><td>${esc(w.name)}</td><td><span class="st st-${esc(w.status)}">${esc(w.status)}</span></td>
          <td>${w.nodes}</td><td>${Object.entries(w.counts || {}).map(([k, v]) => `${v} ${esc(k)}`).join(', ')}</td><td>${ago(w.updated)}</td>
          <td><button class="chip-btn" data-wf="${esc(w.id)}">Open</button></td></tr>`).join('');
        m.querySelector('#mj-body').innerHTML = `
          <h3 class="adm-h">Jobs <span class="muted small">this session of the server; finished results are under Analyse</span></h3>
          ${rows ? `<div class="adm-scroll"><table class="adm-table"><thead><tr><th>Job</th><th>Task</th><th>Code</th><th>Machine</th><th>Structure</th><th>Status</th><th>Time</th><th>E (eV)</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">No jobs yet: start one in Calcul.</p>'}
          <h3 class="adm-h">Workflows</h3>
          ${wrows ? `<div class="adm-scroll"><table class="adm-table"><thead><tr><th>Name</th><th>Status</th><th>Nodes</th><th>Node states</th><th>Changed</th><th></th></tr></thead><tbody>${wrows}</tbody></table></div>` : '<p class="muted">No workflows yet.</p>'}
          <p class="muted small">Your machines: ${esc((user.limits.hosts || []).join(', ') || 'none yet — ask an administrator')} · at most ${user.limits.max_jobs} jobs at a time, ${user.limits.max_cores} cores per job${user.limits.gpus ? ', GPUs' : ''}, ${user.limits.max_workflows} workflows.</p>`;
      } catch (err) { m.querySelector('#mj-body').innerHTML = `<div class="sv-problems">${esc(err.message)}</div>`; }
    };
    m.addEventListener('click', async (e) => {
      const c = e.target.closest('[data-cancel]');
      if (c) { try { await call(`solver/jobs/${c.dataset.cancel}/cancel`, {}); load(); } catch (err) { app.toast(err.message, 'error'); } }
      const w = e.target.closest('[data-wf]');
      if (w) { app.closeModal(); app.openWorkflow(w.dataset.wf); }
    });
    load();
    timer = setInterval(load, 8000);
  }

  // ------------------------------------------------------------------ password and two-factor codes
  function passwordDialog() {
    const m = app.modal('Change password', `<form class="auth-form" id="pw-form" autocomplete="on">
        <input type="text" name="username" value="${esc(user.username)}" autocomplete="username" hidden />
        <label>Current password<input type="password" name="old" autocomplete="current-password" required /></label>
        <label>New password<input type="password" name="new" autocomplete="new-password" minlength="12" required /></label>
        <label>New password again<input type="password" name="new2" autocomplete="new-password" required /></label>
        <p class="muted small">At least 12 characters; a passphrase of a few words is easiest. Your other sessions are signed out.</p>
        <div class="auth-err" id="pw-err"></div><button class="btn primary" type="submit">Change password</button></form>`, { narrow: true });
    m.querySelector('#pw-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      const err = m.querySelector('#pw-err');
      if (f.get('new') !== f.get('new2')) { err.textContent = 'The new passwords differ.'; return; }
      try { await call('auth/password', { old: f.get('old'), new: f.get('new') }); app.closeModal(); app.toast('Password changed'); } catch (x) { err.textContent = x.message; }
    });
  }

  function totpDialog() {
    if (user.totp) {
      const m = app.modal('Two-factor codes', `<p>Two-factor codes are <b>on</b>: signing in asks for a code from your authenticator app (or a recovery code).</p>
        ${user.role === 'admin' ? '<p class="muted">Administrators keep them on.</p>' : `<form class="auth-form" id="tf-off"><label>Password to turn them off<input type="password" name="password" autocomplete="current-password" required /></label>
        <div class="auth-err" id="tf-err"></div><button class="btn" type="submit">Turn off</button></form>`}`, { narrow: true });
      m.querySelector('#tf-off')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try { await call('auth/totp', { action: 'off', password: new FormData(e.target).get('password') }); app.toast('Two-factor codes are off'); setTimeout(() => location.reload(), 600); } catch (x) { m.querySelector('#tf-err').textContent = x.message; }
      });
      return;
    }
    const m = app.modal('Two-factor codes', `<p>With two-factor codes, signing in also asks for a 6-digit code from an authenticator app on your phone (Google Authenticator, Microsoft Authenticator, 1Password, …).</p>
      <form class="auth-form" id="tf-begin"><label>Your password<input type="password" name="password" autocomplete="current-password" required /></label>
      <div class="auth-err" id="tf-err"></div><button class="btn primary" type="submit">Set up</button></form><div id="tf-step2"></div>`, { narrow: true });
    m.querySelector('#tf-begin').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const r = await call('auth/totp', { action: 'begin', password: new FormData(e.target).get('password') });
        e.target.hidden = true;
        m.querySelector('#tf-step2').innerHTML = totpSetupHTML(r) + `<form class="auth-form" id="tf-confirm"><label>Code from the app<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required /></label>
          <div class="auth-err" id="tf-err2"></div><button class="btn primary" type="submit">Turn on</button></form>`;
        m.querySelector('#tf-confirm').addEventListener('submit', async (e2) => {
          e2.preventDefault();
          try {
            const r2 = await call('auth/totp', { action: 'confirm', code: new FormData(e2.target).get('code') });
            m.querySelector('#tf-step2').innerHTML = recoveryHTML(r2.recovery) + '<button class="btn primary" id="tf-done">Done</button>';
            m.querySelector('#tf-done').addEventListener('click', () => location.reload());
          } catch (x) { m.querySelector('#tf-err2').textContent = x.message; }
        });
      } catch (x) { m.querySelector('#tf-err').textContent = x.message; }
    });
  }

  // ------------------------------------------------------------------ administration
  function adminPanel() {
    const m = app.modal('Administration', `<div class="seg adm-tabs"><button data-tab="users" class="active">Users</button><button data-tab="machines">Machines</button><button data-tab="audit">Audit log</button></div>
      <div id="adm-body" class="muted">Loading…</div>`, { wide: true });
    let tab = 'users', timer = null, hosts = [];
    const body = () => m.querySelector('#adm-body');
    const show = async () => {
      if (!document.body.contains(m)) { clearInterval(timer); return; }
      try {
        if (tab === 'users') {
          if (body().querySelector('.adm-users input:focus, .adm-users select:focus')) return; // not while typing
          const d = await call('admin/users');
          hosts = d.hosts;
          body().innerHTML = usersHTML(d.users, hosts);
        } else if (tab === 'machines') {
          body().innerHTML = machinesHTML((await call('admin/machines')).machines);
        } else {
          const ev = (await call('admin/audit?limit=300')).events;
          body().innerHTML = `<div class="adm-scroll tall"><table class="adm-table"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Detail</th><th>Address</th></tr></thead><tbody>${ev.map((e) => `<tr class="${/fail|refused/.test(e.action) ? 'warn' : ''}">
            <td class="mono">${new Date(e.t * 1000).toLocaleString()}</td><td>${esc(e.user || '—')}</td><td>${esc(e.action)}</td><td>${esc(e.detail)}</td><td class="mono">${esc(e.ip || '')}</td></tr>`).join('')}</tbody></table></div>`;
        }
      } catch (err) { body().innerHTML = `<div class="sv-problems">${esc(err.message)}</div>`; }
    };
    m.querySelector('.adm-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (!b) return;
      tab = b.dataset.tab;
      m.querySelectorAll('.adm-tabs button').forEach((x) => x.classList.toggle('active', x === b));
      body().innerHTML = '<span class="muted">Loading…</span>';
      show();
    });
    m.addEventListener('submit', async (e) => {
      if (e.target.id !== 'adm-add') return;
      e.preventDefault();
      const f = new FormData(e.target);
      try {
        const r = await call('admin/users', { username: f.get('username').trim().toLowerCase(), display: f.get('display'), role: 'user',
          limits: { hosts: hosts.filter((h) => f.get(`h-${h.name}`)).map((h) => h.name), max_jobs: 2, max_cores: 4, gpus: false, max_workflows: 10 } });
        await show();
        linkBox(body(), r.user.username, r.link);
      } catch (x) { app.toast(x.message, 'error'); }
    });
    m.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-u]');
      if (!b) {
        const c = e.target.closest('[data-job-cancel]');
        if (c && confirm(`Cancel job ${c.dataset.jobCancel} of ${c.dataset.user}?`)) {
          try { await call(`admin/jobs/${c.dataset.jobCancel}/cancel`, {}); show(); } catch (x) { app.toast(x.message, 'error'); }
        }
        const cp = e.target.closest('[data-copy]');
        if (cp) { navigator.clipboard?.writeText(cp.dataset.copy).then(() => app.toast('Link copied')); }
        return;
      }
      const name = b.dataset.u, act = b.dataset.act;
      try {
        if (act === 'save') {
          const row = b.closest('tr');
          const v = (k) => row.querySelector(`[data-k="${k}"]`);
          const limits = { hosts: [...row.querySelectorAll('[data-host]:checked')].map((x) => x.dataset.host), max_jobs: +v('max_jobs').value,
            max_cores: +v('max_cores').value, gpus: v('gpus').checked, max_workflows: +v('max_workflows').value };
          const changes = { limits };
          if (v('role').value !== b.dataset.role) changes.role = v('role').value;
          await call(`admin/users/${name}`, changes);
          app.toast(`Saved ${name}`);
          show();
        } else if (act === 'invite') {
          if (!confirm(`New setup link for ${name}? Their password and two-factor codes are reset and they are signed out.`)) return;
          const r = await call(`admin/users/${name}/invite`, {});
          linkBox(body(), name, r.link);
        } else if (act === 'logout') {
          const r = await call(`admin/users/${name}/logout`, {});
          app.toast(`${name}: ${r.signed_out} session${r.signed_out === 1 ? '' : 's'} signed out`);
          show();
        } else if (act === 'disable' || act === 'enable') {
          await call(`admin/users/${name}`, { disabled: act === 'disable' });
          show();
        } else if (act === 'delete') {
          if (!confirm(`Delete the account ${name}? Their workflows stay in the workflow folder of the server; their sessions end now.`)) return;
          await call(`admin/users/${name}/delete`, {});
          show();
        }
      } catch (x) { app.toast(x.message, 'error'); }
    });
    show();
    timer = setInterval(() => { if (tab !== 'audit') show(); }, 10000);
  }

  function linkBox(container, name, link) {
    const box = document.createElement('div');
    box.className = 'adm-link';
    box.innerHTML = `<b>Setup link for ${esc(name)}</b> (one use, valid 48 hours; send it privately, e.g. by e-mail or chat):
      <div class="adm-link-row"><input readonly value="${esc(link)}" /><button class="btn small" data-copy="${esc(link)}">Copy</button></div>`;
    container.prepend(box);
    box.querySelector('input').select();
  }

  function usersHTML(users, hosts) {
    const rows = users.map((u) => {
      const L = u.limits;
      const status = u.disabled ? '<span class="st st-error">disabled</span>' : !u.has_password ? '<span class="st st-queued">invited</span>' : u.locked ? '<span class="st st-error">locked</span>' : '<span class="st st-done">active</span>';
      return `<tr><td><b>${esc(u.username)}</b><div class="muted small">${esc(u.display)}</div></td>
        <td><select data-k="role"><option ${u.role === 'user' ? 'selected' : ''}>user</option><option ${u.role === 'admin' ? 'selected' : ''} ${u.totp ? '' : 'disabled'}>admin</option></select></td>
        <td>${status}<div class="muted small">2FA ${u.totp ? 'on' : 'off'} · ${ago(u.last_login)}</div></td>
        <td class="adm-hosts">${hosts.map((h) => `<label title="${esc(h.label)}"><input type="checkbox" data-host="${esc(h.name)}" ${L.hosts.includes(h.name) ? 'checked' : ''} /> ${esc(h.name)}</label>`).join('')}</td>
        <td><input type="number" data-k="max_jobs" min="0" max="50" value="${L.max_jobs}" /></td>
        <td><input type="number" data-k="max_cores" min="1" max="1024" value="${L.max_cores}" /></td>
        <td><input type="checkbox" data-k="gpus" ${L.gpus ? 'checked' : ''} /></td>
        <td><input type="number" data-k="max_workflows" min="0" max="300" value="${L.max_workflows}" /></td>
        <td class="mono">${u.jobs} / ${u.workflows}<div class="muted small">${u.sessions} session${u.sessions === 1 ? '' : 's'}</div></td>
        <td class="adm-acts"><button class="btn small primary" data-u="${esc(u.username)}" data-act="save" data-role="${esc(u.role)}">Save</button>
          <button class="chip-btn" data-u="${esc(u.username)}" data-act="invite" title="New one-time setup link: resets the password and two-factor codes">Setup link</button>
          <button class="chip-btn" data-u="${esc(u.username)}" data-act="logout">Sign out</button>
          <button class="chip-btn" data-u="${esc(u.username)}" data-act="${u.disabled ? 'enable' : 'disable'}">${u.disabled ? 'Enable' : 'Disable'}</button>
          <button class="chip-btn danger" data-u="${esc(u.username)}" data-act="delete">Delete</button></td></tr>`;
    }).join('');
    return `<form class="adm-add" id="adm-add"><b>New user</b>
        <input name="username" placeholder="user name (a-z, 0-9, - _)" pattern="[a-z][a-z0-9_\\-]{1,31}" required autocapitalize="none" spellcheck="false" />
        <input name="display" placeholder="full name" />
        <span class="adm-hosts">${hosts.map((h) => `<label><input type="checkbox" name="h-${esc(h.name)}" /> ${esc(h.name)}</label>`).join('')}</span>
        <button class="btn primary small" type="submit">Create and get a setup link</button></form>
      <div class="adm-scroll"><table class="adm-table adm-users"><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Machines</th><th>Jobs ≤</th><th>Cores/job ≤</th><th>GPU</th><th>Workflows ≤</th><th>Now: jobs / wf</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>
      <p class="muted small">An administrator must have two-factor codes on (the user turns them on under Account). Limits apply to new jobs; running ones finish.</p>`;
  }

  function machinesHTML(machines) {
    return `<div class="adm-machines">${machines.map((h) => {
      const L = h.load || {};
      const cpus = L.cpus || h.resources?.cpus || 1;
      const pct = L.load ? Math.min(100, (100 * L.load[0]) / cpus) : 0;
      const mem = L.mem_total_gb ? 100 * (1 - (L.mem_free_gb ?? 0) / L.mem_total_gb) : 0;
      const bar = (p, label) => `<div class="adm-bar"><div style="width:${p.toFixed(0)}%;background:${p > 90 ? 'var(--danger)' : p > 70 ? 'var(--sel)' : 'var(--ok)'}"></div><span>${label}</span></div>`;
      const busy = (h.workers || []).filter((w) => w.busy).length;
      const jobs = (h.jobs || []).map((j) => `<tr><td class="mono">${esc(j.id)}</td><td><b>${esc(j.user || '(server)')}</b></td><td>${esc(j.task)} · ${esc(j.backend)}</td>
        <td>${j.atoms} atoms</td><td class="mono">${j.resources ? `${j.resources.mpi}×${j.resources.threads}${j.resources.gpus ? ` +${j.resources.gpus} GPU` : ''}` : ''}</td>
        <td><span class="st st-${esc(j.status)}">${esc(j.status)}${j.position ? ` #${j.position}` : ''}</span></td><td class="mono">${j.started ? dur(Date.now() / 1000 - j.started) : ago(j.created)}</td>
        <td><button class="chip-btn danger" data-job-cancel="${esc(j.id)}" data-user="${esc(j.user || '')}">Cancel</button></td></tr>`).join('');
      return `<div class="adm-machine"><div class="adm-mh"><b>${esc(h.label)}</b> <span class="muted">${esc(h.name)} · ${esc(h.where || '')}</span>
          <span class="st st-${h.state === 'ok' ? 'done' : h.state === 'error' ? 'error' : 'queued'}">${esc(h.state)}</span></div>
        ${h.problem ? `<div class="sv-problems">${esc(h.problem)}</div>` : ''}
        <div class="adm-stats">
          ${L.load ? bar(pct, `load ${L.load.map((x) => x.toFixed(2)).join(' / ')} on ${cpus} cores`) : `<div class="muted small">${esc(L.error || 'reading the load…')}</div>`}
          ${L.mem_total_gb ? bar(mem, `memory ${(L.mem_total_gb - (L.mem_free_gb ?? 0)).toFixed(1)} of ${L.mem_total_gb} GB`) : ''}
          ${(L.gpus || []).map((g, i) => bar(g.util, `GPU ${i}: ${g.util}% · ${(g.mem_used_mb / 1024).toFixed(1)} of ${(g.mem_total_mb / 1024).toFixed(1)} GB`)).join('')}
          ${L.slurm && Object.keys(L.slurm).length ? `<div class="muted small">Slurm jobs of the service account: ${Object.entries(L.slurm).map(([k, v]) => `${v} ${esc(k.toLowerCase())}`).join(', ')}</div>` : ''}
          <div class="muted small">MaterialBuilder: ${busy} of ${h.parallel} job slots busy, ${(h.workers || []).length} worker${(h.workers || []).length === 1 ? '' : 's'}, ${(h.jobs || []).filter((j) => j.status === 'queued').length} waiting${L.t ? ` · read ${ago(L.t)}` : ''}</div>
        </div>
        ${jobs ? `<table class="adm-table"><thead><tr><th>Job</th><th>User</th><th>Task</th><th>Size</th><th>Proc×thr</th><th>Status</th><th>Time</th><th></th></tr></thead><tbody>${jobs}</tbody></table>` : '<div class="muted small">No jobs.</div>'}
      </div>`;
    }).join('')}</div>`;
  }
}

function totpSetupHTML(r) {
  const key = r.totp_key.replace(/(.{4})/g, '$1 ').trim();
  let qr = '';
  try { qr = qrSvg(r.totp_uri, { size: 184, label: 'QR code of the authenticator key' }); } catch { /* the typed key below still works */ }
  return `<div class="totp-box"><p>1. Scan this code with your authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, …):</p>
    ${qr ? `<div class="qr-wrap">${qr}</div>` : ''}
    <p class="muted small">Or type the key into the app (time-based, 6 digits), or <a href="${esc(r.totp_uri)}">open it in the app</a> on this device:</p>
    <div class="totp-key mono">${esc(key)}</div><p class="muted small">Keep the code and the key secret: they are your second factor.</p><p>2. Type the 6-digit code the app shows.</p></div>`;
}

function recoveryHTML(codes) {
  if (!codes?.length) return '';
  return `<div class="totp-box"><p><b>Recovery codes.</b> Each opens your account once if you lose the phone. Store them somewhere safe now: they are not shown again.</p>
    <div class="recovery mono">${codes.map((c) => `<span>${esc(c)}</span>`).join('')}</div></div>`;
}

// ------------------------------------------------------------------ the sign-in and setup screens (before the app is usable)
function screen(html) {
  const el = document.createElement('div');
  el.className = 'auth-screen';
  el.innerHTML = `<div class="auth-card"><div class="auth-brand"><img src="icons/icon-192.png" alt="" /><span>Material<b>Builder</b></span></div>${html}</div>`;
  document.body.appendChild(el);
  return el;
}

function loginScreen() {
  const el = screen(`<form class="auth-form" id="login-form" autocomplete="on">
      <label>User name<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required autofocus /></label>
      <label>Password<input type="password" name="password" autocomplete="current-password" required /></label>
      <label id="code-row" hidden>Code from your authenticator app<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="11" placeholder="6 digits, or a recovery code" /></label>
      <div class="auth-err" id="login-err"></div>
      <button class="btn primary" type="submit">Sign in</button>
      <p class="muted small">No account? Ask an administrator for a setup link. Forgot the password? An administrator can send a new setup link.</p>
    </form>`);
  el.querySelector('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = el.querySelector('#login-err');
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true;
    err.textContent = '';
    try {
      const me = await call('auth/login', { username: f.get('username').trim().toLowerCase(), password: f.get('password'), code: (f.get('code') || '').trim() || undefined });
      sessionStorage.setItem('mb-token', me.csrf);
      location.reload();
    } catch (x) {
      btn.disabled = false;
      if (x.data?.need_code) {
        el.querySelector('#code-row').hidden = false;
        el.querySelector('[name=code]').focus();
        err.textContent = x.message;
      } else err.textContent = x.message;
    }
  });
}

async function setupScreen(token) {
  let info;
  try { info = await call('auth/invite', { token }); } catch (x) {
    screen(`<p class="auth-err">${esc(x.message)}</p><a class="btn" href="./">Sign in</a>`);
    return;
  }
  const el = screen(`<h2>Set up your account</h2><p>User name: <b>${esc(info.username)}</b>${info.role === 'admin' ? ' (administrator)' : ''}</p>
    <form class="auth-form" id="setup-form" autocomplete="on">
      <input type="text" name="username" value="${esc(info.username)}" autocomplete="username" hidden />
      <label>Choose a password<input type="password" name="password" autocomplete="new-password" minlength="12" required autofocus /></label>
      <label>The password again<input type="password" name="password2" autocomplete="new-password" required /></label>
      <p class="muted small">At least 12 characters; a passphrase of a few words is easiest. This link works once and until ${new Date(info.expires * 1000).toLocaleString()}.</p>
      <div id="setup-totp"></div>
      <div class="auth-err" id="setup-err"></div>
      <button class="btn primary" type="submit">${info.role === 'admin' ? 'Continue' : 'Set password'}</button>
    </form>`);
  const form = el.querySelector('#setup-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const err = el.querySelector('#setup-err');
    err.textContent = '';
    if (f.get('password') !== f.get('password2')) { err.textContent = 'The passwords differ.'; return; }
    try {
      const r = await call('auth/setup', { token, password: f.get('password'), code: (f.get('code') || '').trim() || undefined });
      if (r.totp_key) { // an administrator: the authenticator app first
        el.querySelector('#setup-totp').innerHTML = totpSetupHTML(r) + '<label>Code from the app<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required /></label>';
        form.querySelector('button[type=submit]').textContent = 'Finish';
        form.querySelector('[name=code]').focus();
        return;
      }
      el.querySelector('.auth-card').innerHTML = `<h2>Your account is ready</h2>${recoveryHTML(r.recovery)}<a class="btn primary" href="./">Sign in</a>`;
    } catch (x) { err.textContent = x.message; }
  });
}
