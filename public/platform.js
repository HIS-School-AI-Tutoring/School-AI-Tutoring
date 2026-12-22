/* Standalone website layer for AI-Tutoring With H-I-S.
   app.js was written against claude.use(...). Here the same calls are served by
   this site's own server (/api/*) and by the browser:
   - "sample": AI replies (Google Gemini) streamed from /api/chat; the API key stays on the server
   - "db": the library and products, saved in this browser (IndexedDB)
   - "user": one local user
   - voice output and input fall back to the browser's own speech features
   It also adds HISPlatform.fetchPage and HISPlatform.drive for links and Drive folders. */
(function () {
  if (window.claude) return; // running inside Claude: use Claude's own capabilities
  const CODE_KEY = 'his-access-code';
  let cfgP = null;
  const cfg = () => (cfgP ||= fetch('/api/config').then(r => r.json()).catch(() => ({ webSearch: false, accessCode: false, driveKey: '' })));
  const code = () => { try { return localStorage.getItem(CODE_KEY) || ''; } catch { return ''; } };

  /* ---------- access code gate ---------- */
  let gateWait = null;
  function askCode(msg) {
    const gate = document.getElementById('gate');
    if (!gate) return Promise.resolve();
    gate.hidden = false;
    document.getElementById('gateErr').textContent = msg || '';
    document.getElementById('gateCode').focus();
    return (gateWait ||= new Promise(ok => {
      document.getElementById('gateForm').onsubmit = e => {
        e.preventDefault();
        try { localStorage.setItem(CODE_KEY, document.getElementById('gateCode').value.trim()); } catch {}
        gate.hidden = true; gateWait = null; ok();
      };
    }));
  }
  cfg().then(c => { if (c.accessCode && !code()) askCode(); });

  async function api(path, opts = {}) {
    const r = await fetch(path, { ...opts, headers: { 'Content-Type': 'application/json', 'X-Access-Code': code(), ...(opts.headers || {}) } });
    if (r.status === 401) { await askCode('That access code is not right. Please try again.'); return api(path, opts); }
    return r;
  }

  const b64 = blob => new Promise((ok, no) => {
    const fr = new FileReader();
    fr.onload = () => ok(String(fr.result).split(',')[1]);
    fr.onerror = () => no(fr.error);
    fr.readAsDataURL(blob);
  });

  /* ---------- sample: ask the AI ---------- */
  async function sample(input, opts = {}) {
    const body = typeof input === 'string' ? { prompt: input } : { messages: input };
    body.webSearch = !!opts.webSearch;
    if (opts.images?.length) body.images = await Promise.all(opts.images.map(async b => ({ type: b.type || 'image/jpeg', data: await b64(b) })));
    const r = await api('/api/chat', { method: 'POST', body: JSON.stringify(body), signal: opts.signal });
    if (!r.ok) { const e = await r.json().catch(() => ({})); throw { code: e.code || 'server_error', message: e.error || `Error ${r.status}` }; }
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = '', text = '', sources = [], suggestions = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 2);
        if (!line.startsWith('data:')) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (ev.t) { text += ev.t; opts.onText?.({ text, delta: ev.t }); }
        if (ev.error) throw { code: ev.code || 'server_error', message: ev.error, text };
        if (ev.done) { sources = ev.sources || []; suggestions = ev.suggestions || ''; }
      }
    }
    return { text, truncated: false, sources, suggestions };
  }
  sample.limits = async () => { const c = await cfg(); return { images: true, webSearch: !!c.webSearch }; };
  sample.json = async (input, opts) => JSON.parse((await sample(input, opts)).text.replace(/^```(json)?|```$/g, ''));

  /* ---------- db: this browser's IndexedDB ---------- */
  function idb() {
    return new Promise((ok, no) => {
      const r = indexedDB.open('his-tutor', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('docs');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => no(r.error);
    });
  }
  let dbP = null;
  const tx = async (mode, fn) => {
    const d = await (dbP ||= idb());
    return new Promise((ok, no) => {
      const t = d.transaction('docs', mode), st = t.objectStore('docs');
      const out = fn(st);
      t.oncomplete = () => ok(out?.result ?? out);
      t.onerror = () => no(t.error);
    });
  };
  const snapOf = (id, v) => ({ id, exists: v !== undefined, data: () => v });
  const db = {
    collection(path) {
      return {
        async get() {
          const range = IDBKeyRange.bound(path + '/', path + '/\uffff');
          const [keys, vals] = await Promise.all([tx('readonly', st => st.getAllKeys(range)), tx('readonly', st => st.getAll(range))]);
          const docs = keys.map((k, i) => [k, vals[i]]).filter(([k]) => !k.slice(path.length + 1).includes('/')).map(([k, v]) => snapOf(k.split('/').pop(), v));
          return { docs, metadata: { fromCache: false } };
        }
      };
    },
    doc(path) {
      return {
        set: v => tx('readwrite', st => { st.put(JSON.parse(JSON.stringify(v)), path); }),
        delete: () => tx('readwrite', st => { st.delete(path); }),
        get: async () => snapOf(path.split('/').pop(), await tx('readonly', st => st.get(path)))
      };
    }
  };
  const user = { id: async () => 'local', isOwner: async () => true };

  window.claude = {
    use: async name => {
      if (name === 'sample') return sample;
      if (name === 'db') return 'indexedDB' in window ? db : null;
      if (name === 'user') return user;
      return null; // tts and dictation: the app uses the browser's own speech features
    }
  };

  /* ---------- links and Google Drive ---------- */
  const fromB64 = (data, type) => { const bin = atob(data), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Blob([u], { type }); };
  async function fetchPage(url) {
    const r = await api('/api/fetch-url', { method: 'POST', body: JSON.stringify({ url }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Could not read that link.');
    if (j.kind === 'text') return { title: j.title, text: j.text };
    const items = await Parsers.read(j.name, await fromB64(j.data, j.type).arrayBuffer());
    return { title: j.title, text: items.map(it => it.text || '').join('\n\n') };
  }

  const GOOGLE_EXPORT = {
    'application/vnd.google-apps.document': ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
    'application/vnd.google-apps.spreadsheet': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
    'application/vnd.google-apps.presentation': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx']
  };
  function driveIds(url) {
    const folder = url.match(/\/folders\/([\w-]+)/)?.[1];
    const file = url.match(/\/d\/([\w-]+)/)?.[1] || new URL(url).searchParams.get('id');
    return { folder, file };
  }
  const G = 'https://www.googleapis.com/drive/v3/files';
  async function gjson(u) {
    const r = await fetch(u);
    if (!r.ok) {
      if (r.status === 404 || r.status === 403) throw new Error('Drive did not allow access. Share the folder as "Anyone with the link" and try again.');
      throw new Error(`Drive answered with error ${r.status}.`);
    }
    return r.json();
  }
  const drive = {
    async list(url) {
      const { driveKey: key } = await cfg();
      if (!key) throw new Error('Drive links are not set up on this site yet. Download the folder as a ZIP and upload it instead.');
      const { folder, file } = driveIds(url);
      const fields = 'files(id,name,mimeType,size),nextPageToken';
      if (file && !folder) return [await gjson(`${G}/${file}?fields=id,name,mimeType,size&supportsAllDrives=true&key=${key}`)];
      if (!folder) throw new Error('That does not look like a Drive folder or file link.');
      const out = [], queue = [[folder, 0]];
      while (queue.length && out.length < 120) {
        const [id, depth] = queue.shift();
        let token = '';
        do {
          const q = encodeURIComponent(`'${id}' in parents and trashed=false`);
          const j = await gjson(`${G}?q=${q}&fields=${fields}&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true&key=${key}${token ? '&pageToken=' + token : ''}`);
          for (const f of j.files || []) {
            if (f.mimeType === 'application/vnd.google-apps.folder') { if (depth < 3) queue.push([f.id, depth + 1]); }
            else if (GOOGLE_EXPORT[f.mimeType] || Parsers.kindOf(f.name) !== 'unknown') out.push(f);
          }
          token = j.nextPageToken || '';
        } while (token && out.length < 120);
      }
      return out;
    },
    async download(f) {
      const { driveKey: key } = await cfg();
      const ex = GOOGLE_EXPORT[f.mimeType];
      const u = ex ? `${G}/${f.id}/export?mimeType=${encodeURIComponent(ex[0])}&key=${key}` : `${G}/${f.id}?alt=media&supportsAllDrives=true&key=${key}`;
      const r = await fetch(u);
      if (!r.ok) throw new Error(`Could not download ${f.name} (error ${r.status}).`);
      const blob = await r.blob();
      const file = new File([blob], ex && !f.name.endsWith(ex[1]) ? f.name + ex[1] : f.name, { type: blob.type });
      return file;
    }
  };
  // Optional realistic talking video: returns a video address, or throws.
  async function talk(text, signal) {
    const r = await api('/api/talk', { method: 'POST', body: JSON.stringify({ text }), signal });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'Video failed');
    for (let i = 0; i < 60; i++) {
      await new Promise(ok => setTimeout(ok, 1500));
      if (signal?.aborted) throw new Error('Stopped');
      const s = await (await api('/api/talk?id=' + encodeURIComponent(j.id))).json();
      if (s.status === 'done' && /^https:\/\//.test(s.url || '')) return s.url;
      if (s.status === 'error' || s.status === 'rejected' || s.error) throw new Error(s.error || 'Video failed');
    }
    throw new Error('The video took too long');
  }

  window.HISPlatform = { fetchPage, drive, talk, config: cfg };
  // Without a Drive key the page shows the ZIP steps for Drive links instead.
  cfg().then(c => { if (!c.driveKey) window.HISPlatform.drive = null; if (!c.video) window.HISPlatform.talk = null; });
})();
