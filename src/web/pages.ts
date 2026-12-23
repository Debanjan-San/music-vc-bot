import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { COUNTRIES } from './countries.ts';

const APP_CSS = readFileSync(new URL('./app.css', import.meta.url), 'utf8');
const CSS_VERSION = createHash('sha1').update(APP_CSS).digest('hex').slice(0, 10);

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function layout(options: { title: string; body: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(options.title)} · Music VC Bot</title>
  <link rel="stylesheet" href="/assets/app.css?v=${CSS_VERSION}">
</head>
<body>
  <header>
    <div class="brand">Music<span>VC</span> Bot</div>
    <nav>
      <a href="/">Pairing</a>
      <a href="/cookie">YouTube cookie</a>
      <a href="/status">Status</a>
    </nav>
  </header>
  <main>${options.body}</main>
  <footer>Single-account WhatsApp music bot · owner console</footer>
</body>
</html>`;
}

export function pairingPage(): string {
  const body = `
    <h1>Link your bot</h1>
    <p class="lead">Enter the WhatsApp number, then type the pair code on the phone:</p>

    <div class="card">
      <form id="start-form" autocomplete="off">
        <div class="phone-field">
          <div class="phone-composite">
            <button id="country-btn" class="country-trigger" type="button" aria-haspopup="listbox" aria-expanded="false">Country</button>
            <input id="phone" class="phone-input" name="phone" type="tel" inputmode="tel" placeholder="WhatsApp number" autocomplete="tel-national" required>
          </div>
          <div id="country-menu" class="country-menu" hidden>
            <input id="country-search" class="country-search" type="search" placeholder="Search country or code" autocomplete="off">
            <div id="country-list" class="country-list" role="listbox"></div>
          </div>
        </div>
        <p class="small muted" style="margin-top:10px">On the phone: WhatsApp → Linked devices → Link a device → Link with phone number instead.</p>
      </form>
    </div>

    <div class="card">
      <div class="code-header">
        <h2 style="margin:0">Pair code</h2>
        <span id="status-badge" class="badge">idle</span>
      </div>
      <div id="pair-error"></div>
      <div id="code-tiles" class="code-tiles" hidden></div>
      <div class="code-header">
        <span id="code-meta" class="small muted" hidden></span>
        <button id="copy-btn" class="copy-chip" type="button" hidden>Copy</button>
      </div>
      <div class="row" style="margin-top:14px">
        <button id="cancel-btn" type="button" class="danger">Cancel</button>
        <button id="reset-btn" type="button" class="danger">Reset session and get new login</button>
      </div>
    </div>

    <script>
      const $ = (id) => document.getElementById(id);
      const COUNTRIES = ${JSON.stringify(COUNTRIES)};
      let current = null;
      let selectedDial = '';

      const fmtLeft = (ms) => {
        if (!ms || ms <= 0) return '-';
        const s = Math.ceil(ms / 1000);
        return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      };

      async function api(path, options) {
        const res = await fetch(path, Object.assign({
          headers: { 'content-type': 'application/json' }
        }, options || {}));
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        return data;
      }

      function render(data) {
        if (data.pairing !== undefined) current = data.pairing;
        const p = current;
        const bot = data.bot;
        $('status-badge').textContent = p ? p.status : 'idle';

        const err = $('pair-error');
        err.innerHTML = '';
        if (p && p.lastError) {
          const el = document.createElement('div');
          el.className = 'alert';
          el.textContent = p.lastError;
          err.appendChild(el);
        }

        const hasCode = Boolean(p && p.code && p.status === 'code');
        const tiles = $('code-tiles');
        tiles.innerHTML = '';
        tiles.hidden = !hasCode;
        $('copy-btn').hidden = !hasCode;
        $('code-meta').hidden = !hasCode;
        if (hasCode) {
          for (let i = 0; i < p.code.length; i += 1) {
            if (i === 4) {
              const sep = document.createElement('span');
              sep.className = 'code-sep';
              sep.textContent = '-';
              tiles.appendChild(sep);
            }
            const tile = document.createElement('span');
            tile.className = 'code-tile';
            tile.textContent = p.code[i];
            tiles.appendChild(tile);
          }
          const left = fmtLeft((p.codeExpiresAt || 0) - Date.now());
          $('code-meta').textContent = 'Expires in ' + left + ', refreshes automatically';
        }

        if (bot) {
          document.title = (bot.connected ? 'Connected' : 'Disconnected') + ' · Music VC Bot';
        }
      }

      async function poll() {
        try { render(await api('/api/status')); }
        catch (e) { /* keep the last view on transient errors */ }
      }

      function showFormError(message) {
        const el = document.createElement('div');
        el.className = 'alert';
        el.textContent = message;
        $('pair-error').innerHTML = '';
        $('pair-error').appendChild(el);
      }

      const countryBtn = $('country-btn');
      const countryMenu = $('country-menu');
      const countrySearch = $('country-search');
      const countryList = $('country-list');

      function closeCountryMenu() {
        countryMenu.hidden = true;
        countryBtn.setAttribute('aria-expanded', 'false');
      }

      function selectCountry(dial) {
        selectedDial = dial;
        countryBtn.textContent = dial === 'other' ? 'Other' : '+' + dial;
        closeCountryMenu();
      }

      function renderCountries(filter) {
        const query = (filter || '').trim().toLowerCase();
        countryList.innerHTML = '';
        const matches = COUNTRIES.filter((country) =>
          !query || country.name.toLowerCase().includes(query) || country.dial.includes(query)
        );
        for (const country of matches) {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'country-item';
          item.setAttribute('role', 'option');
          const name = document.createElement('span');
          name.textContent = country.name;
          const dial = document.createElement('span');
          dial.className = 'dial';
          dial.textContent = '+' + country.dial;
          item.append(name, dial);
          item.addEventListener('click', () => selectCountry(country.dial));
          countryList.appendChild(item);
        }
        if (matches.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'country-empty';
          empty.textContent = 'No country matches. Use Other and type the code.';
          countryList.appendChild(empty);
        }
        const other = document.createElement('button');
        other.type = 'button';
        other.className = 'country-item';
        const label = document.createElement('span');
        label.textContent = 'Other (type code)';
        other.appendChild(label);
        other.addEventListener('click', () => selectCountry('other'));
        countryList.appendChild(other);
      }

      countryBtn.addEventListener('click', () => {
        if (countryMenu.hidden) {
          countryMenu.hidden = false;
          countryBtn.setAttribute('aria-expanded', 'true');
          countrySearch.value = '';
          renderCountries('');
          countrySearch.focus();
        } else {
          closeCountryMenu();
        }
      });
      countrySearch.addEventListener('input', () => renderCountries(countrySearch.value));
      document.addEventListener('click', (event) => {
        if (countryMenu.hidden) return;
        if (countryMenu.contains(event.target) || countryBtn.contains(event.target)) return;
        closeCountryMenu();
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeCountryMenu();
      });

      $('start-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const countryCode = selectedDial === 'other' ? $('manual-code').value : selectedDial;
        if (!countryCode) {
          showFormError('Select a country code first.');
          return;
        }
        const phone = $('phone').value;
        try {
          await api('/api/pairing/start', {
            method: 'POST',
            body: JSON.stringify({ phone, countryCode })
          });
          await poll();
        } catch (e) {
          showFormError(e.message);
        }
      });

      $('copy-btn').addEventListener('click', async () => {
        if (!current || !current.code) return;
        const code = current.code;
        let copied = false;
        try {
          if (navigator.clipboard) {
            await navigator.clipboard.writeText(code);
            copied = true;
          }
        } catch (e) {
          copied = false;
        }
        if (!copied) {
          const area = document.createElement('textarea');
          area.value = code;
          area.style.position = 'fixed';
          area.style.opacity = '0';
          document.body.appendChild(area);
          area.select();
          try { copied = document.execCommand('copy'); } catch (e) { copied = false; }
          area.remove();
        }
        const btn = $('copy-btn');
        btn.textContent = copied ? 'Copied!' : 'Copy failed';
        setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
      });

      $('cancel-btn').addEventListener('click', async () => {
        try { await api('/api/pairing/cancel', { method: 'POST' }); await poll(); }
        catch (e) { alert(e.message); }
      });
      $('reset-btn').addEventListener('click', async () => {
        if (!confirm('Reset the WhatsApp session? The bot logs out and you must pair it again.')) return;
        try { await api('/api/session/reset', { method: 'POST' }); await poll(); }
        catch (e) { alert(e.message); }
      });

      setInterval(poll, 3000);
      setInterval(() => render({}), 1000);
      poll();
    </script>`;
  return layout({
    title: 'Pairing',
    body,
  });
}

export function cookiePage(options: {
  configured: boolean;
}): string {
  const body = `
    <h1>YouTube cookie</h1>
    <p class="lead">One shared cookie for the bot. Used for age-restricted or private videos.
    It is encrypted before it is stored and never shown again.</p>

    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Current cookie</h2>
        <span class="badge ${options.configured ? 'ok' : ''}">${options.configured ? 'configured' : 'not set'}</span>
      </div>
    </div>

    <div class="card">
      <h2>Upload or paste</h2>
      <div id="cookie-alert"></div>
      <input id="cookie-file" type="file" accept=".txt,text/plain">
      <div style="margin-top:12px">
        <label for="cookie-text">Or paste the Netscape cookie file</label>
        <textarea id="cookie-text" placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;0&#9;SID&#9;..."></textarea>
      </div>
      <button id="save-btn" class="primary" type="button">Save cookie</button>
    </div>

    <script>
      const $ = (id) => document.getElementById(id);
      const alertBox = (kind, text) => {
        const el = document.createElement('div');
        el.className = 'alert ' + kind;
        el.textContent = text;
        $('cookie-alert').innerHTML = '';
        $('cookie-alert').appendChild(el);
      };

      $('cookie-file').addEventListener('change', async (event) => {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        $('cookie-text').value = await file.text();
      });

      $('save-btn').addEventListener('click', async () => {
        try {
          const res = await fetch('/api/cookie', { method: 'POST', body: $('cookie-text').value });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
          alertBox('ok', 'Cookie saved.');
          $('cookie-text').value = '';
          setTimeout(() => location.reload(), 600);
        } catch (e) { alertBox('err', e.message); }
      });
    </script>`;
  return layout({
    title: 'YouTube cookie',
    body,
  });
}

export function statusPage(): string {
  const body = `
    <h1>Status</h1>
    <p class="lead">Live view of the bot connection.</p>

    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Bot</h2>
        <span id="badge" class="badge">unknown</span>
      </div>
    </div>

    <script>
      const $ = (id) => document.getElementById(id);
      async function poll() {
        try {
          const res = await fetch('/api/status');
          const data = await res.json();
          const bot = data.bot;
          $('badge').textContent = !bot ? 'unknown' : (bot.connected ? 'connected' : 'disconnected');
        } catch (e) {
          $('badge').textContent = 'error';
        }
      }
      setInterval(poll, 3000);
      poll();
    </script>`;
  return layout({
    title: 'Status',
    body,
  });
}

export function errorPage(status: number, message: string): string {
  return layout({
    title: `Error ${status}`,
    body: `<h1>${status}</h1><p class="lead">${escapeHtml(message)}</p><p><a href="/">Back to pairing</a></p>`,
  });
}

export function notFoundPage(): string {
  return layout({
    title: 'Not found',
    body: '<h1>404</h1><p class="lead">This page does not exist.</p><p><a href="/">Go to pairing</a></p>',
  });
}

export { APP_CSS };
