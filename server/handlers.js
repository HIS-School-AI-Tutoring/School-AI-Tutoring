// Server side of HIS School "AI Tutoring".
// Holds the Gemini API key (never sent to the browser), streams Gemini's
// replies with Google Search grounding, and reads public web pages for the Library.
import dns from 'node:dns/promises';
import net from 'node:net';

const env = process.env;
const API_KEY = (env.GEMINI_API_KEY || env.GOOGLE_API_KEY || '').trim();
const MODEL = env.GEMINI_MODEL || 'gemini-3.8-flash';
// Used when the main model's free daily limit is used up. Set to "none" to turn off.
const FALLBACK = env.GEMINI_FALLBACK_MODEL === 'none' ? '' : (env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite');
const MAX_TOKENS = Math.min(+env.MAX_TOKENS || 4096, 16000);
const WEB_SEARCH = env.WEB_SEARCH !== 'off';
const ACCESS_CODE = (env.ACCESS_CODE || '').trim();
const RATE = +env.RATE_LIMIT_PER_10_MIN || 40;
const GEMINI_BASE = (env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/$/, '');

/* ---------- helpers ---------- */
async function readJson(req, limit = 24 * 1024 * 1024) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body);
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('Request too large'), { status: 413 }); chunks.push(c); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}
function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
const hits = new Map();
function limited(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'x').split(',')[0].trim();
  const now = Date.now(), win = 10 * 60 * 1000;
  const list = (hits.get(ip) || []).filter(t => now - t < win);
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return list.length > RATE;
}
function codeOk(req) {
  if (!ACCESS_CODE) return true;
  const got = String(req.headers['x-access-code'] || '');
  return got.length === ACCESS_CODE.length && got === ACCESS_CODE;
}

/* ---------- GET /api/config ---------- */
export async function config(req, res) {
  send(res, 200, {
    webSearch: WEB_SEARCH,
    accessCode: !!ACCESS_CODE,
    // A browser key for reading public Drive folders. Restrict it to the
    // Google Drive API and to your site's address in Google Cloud.
    driveKey: env.GOOGLE_DRIVE_BROWSER_KEY || '',
    video: !!env.DID_API_KEY,
    // The free Gemini tier may use messages to improve Google's products.
    privacyNotice: env.PRIVACY_NOTICE !== 'off',
    ready: !!API_KEY
  });
}

/* ---------- POST /api/chat (Server-Sent Events) ---------- */
// Gemini wants {role: "user" | "model", parts: [...]}.
function toContents(messages, images) {
  const contents = messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  if (images.length) contents[contents.length - 1].parts.unshift(...images.map(i => ({ inlineData: { mimeType: i.type, data: i.data } })));
  return contents;
}
// What kind of limit a 429 answer is about.
function quotaKind(err) {
  const text = JSON.stringify(err || {});
  if (/PerDay|per day|daily/i.test(text)) return 'day';
  return 'minute';
}
function retryDelayMs(err) {
  const d = (err?.error?.details || []).find(x => x.retryDelay)?.retryDelay;
  const secs = parseFloat(String(d || '').replace('s', ''));
  return Number.isFinite(secs) ? Math.min(secs * 1000, 20000) : 0;
}
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

// Opens a streaming answer. Retries short limits; moves to the fallback model when
// the free daily limit of the main model is used up. Returns the fetch Response or throws {code, message}.
async function openStream(body, signal) {
  const models = [MODEL, FALLBACK].filter((m, i, a) => m && a.indexOf(m) === i);
  let lastErr = null;
  for (const model of models) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch(`${GEMINI_BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
        method: 'POST', signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': API_KEY },
        body: JSON.stringify(body)
      });
      if (r.ok) return r;
      const err = await r.json().catch(() => ({}));
      lastErr = { status: r.status, err };
      if (r.status === 429) {
        if (quotaKind(err) === 'day') break; // try the next model
        if (attempt < 3) { await sleep(retryDelayMs(err) || 1500 * 2 ** attempt); continue; }
        throw { code: 'rate_limited', message: 'Lots of students are asking at the same time. Please wait a minute and try again.' };
      }
      if (r.status >= 500 && attempt < 2) { await sleep(1200 * (attempt + 1)); continue; }
      break;
    }
    if (lastErr?.status !== 429 && lastErr?.status !== 404) break; // only quota or unknown-model errors move on
  }
  if (lastErr?.status === 429) throw { code: 'daily_quota', message: "Today's free AI limit has been reached. It starts again at 10 AM Cairo time (midnight Pacific). Please come back then." };
  if (lastErr?.status === 400 && /API key/i.test(JSON.stringify(lastErr.err))) throw { code: 'server_error', message: 'The server Gemini key is missing or wrong.' };
  if (lastErr?.status === 403) throw { code: 'server_error', message: 'The Gemini key is not allowed to use this model. Check GEMINI_MODEL and the key in AI Studio.' };
  throw { code: 'server_error', message: 'The AI request failed. Please try again.' };
}

export async function chat(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
  if (!codeOk(req)) return send(res, 401, { error: 'Access code needed', code: 'bad_code' });
  if (limited(req)) return send(res, 429, { error: 'Too many requests', code: 'rate_limited' });
  if (!API_KEY) return send(res, 500, { error: 'GEMINI_API_KEY is not set on the server.', code: 'server_error' });
  let body;
  try { body = await readJson(req); } catch (e) { return send(res, e.status || 400, { error: 'Bad request' }); }

  // The page sends a prompt string or a list of {role, content} turns.
  const messages = typeof body.prompt === 'string'
    ? [{ role: 'user', content: body.prompt.slice(0, 200000) }]
    : (Array.isArray(body.messages) ? body.messages : [])
        .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content)
        .slice(-40)
        .map(m => ({ role: m.role, content: m.content.slice(0, 200000) }));
  if (!messages.length || messages[messages.length - 1].role !== 'user') return send(res, 400, { error: 'The last message must be from the user' });
  const images = (Array.isArray(body.images) ? body.images : []).slice(0, 6)
    .filter(i => /^image\/(png|jpeg|gif|webp)$/.test(i?.type) && typeof i.data === 'string' && i.data.length < 7_000_000);

  const request = {
    contents: toContents(messages, images),
    generationConfig: { maxOutputTokens: MAX_TOKENS, temperature: 0.9 },
    ...(body.webSearch && WEB_SEARCH ? { tools: [{ google_search: {} }] } : {})
  };
  if (env.GEMINI_THINKING_LEVEL) request.generationConfig.thinkingConfig = { thinkingLevel: env.GEMINI_THINKING_LEVEL };

  const ac = new AbortController();
  req.on('close', () => { if (!res.writableEnded) ac.abort(); });
  let upstream;
  try { upstream = await openStream(request, ac.signal); }
  catch (e) {
    if (ac.signal.aborted) return res.end();
    const status = e.code === 'daily_quota' || e.code === 'rate_limited' ? 429 : 502;
    if (e.code === 'server_error') console.error('gemini error', e.message);
    return send(res, status, { error: e.message, code: e.code });
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  const emit = o => res.write(`data: ${JSON.stringify(o)}\n\n`);
  const sources = new Map();
  let suggestions = '', blocked = '';
  try {
    const reader = upstream.body.getReader(), dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
        const line = chunk.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
        if (!line) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        const cand = ev.candidates?.[0];
        for (const part of cand?.content?.parts || []) if (part.text && !part.thought) emit({ t: part.text });
        const gm = cand?.groundingMetadata;
        for (const c of gm?.groundingChunks || []) if (c.web?.uri) sources.set(c.web.uri, c.web.title || c.web.uri);
        if (gm?.searchEntryPoint?.renderedContent) suggestions = gm.searchEntryPoint.renderedContent;
        if (ev.promptFeedback?.blockReason) blocked = ev.promptFeedback.blockReason;
        if (cand?.finishReason === 'SAFETY' || cand?.finishReason === 'PROHIBITED_CONTENT') blocked = cand.finishReason;
      }
    }
    if (blocked) emit({ error: 'The AI did not answer this one. Please ask in another way.', code: 'refusal' });
    emit({ done: true, sources: [...sources].slice(0, 8).map(([url, title]) => ({ url, title })), suggestions });
  } catch (e) {
    if (!ac.signal.aborted) { emit({ error: 'The answer was cut off. Please try again.', code: 'server_error' }); console.error('stream error', e?.message); }
  }
  res.end();
}

/* ---------- POST /api/fetch-url ---------- */
function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}
async function safeUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('That is not a valid web address.'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https links can be read.');
  if (u.username || u.password) throw new Error('Links with a username or password are not allowed.');
  const addrs = await dns.lookup(u.hostname, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error('That website could not be found.');
  if (addrs.some(a => privateIp(a.address))) throw new Error('That address is not allowed.');
  return u;
}
const stripHtml = h => h
  .replace(/<(script|style|noscript|svg|nav|footer)[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/[ \t]{2,}/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();

export async function fetchUrl(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST' });
  if (!codeOk(req)) return send(res, 401, { error: 'Access code needed', code: 'bad_code' });
  if (limited(req)) return send(res, 429, { error: 'Too many requests', code: 'rate_limited' });
  try {
    const { url } = await readJson(req, 10000);
    let u = await safeUrl(url), r;
    for (let i = 0; i < 4; i++) {
      r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'AI-Tutoring-HIS/1.0 (+link reader)', Accept: 'text/html,application/pdf,*/*;q=0.8' } });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { u = await safeUrl(new URL(r.headers.get('location'), u).href); continue; }
      break;
    }
    if (!r.ok) throw new Error(`The page answered with error ${r.status}.`);
    const type = (r.headers.get('content-type') || '').toLowerCase();
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 4_000_000) throw new Error('That page is too large to read (over 4 MB). Download it and upload the file instead.');
    if (type.includes('html') || type.startsWith('text/') || type.includes('json') || type.includes('xml')) {
      const html = buf.toString('utf8');
      const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1]?.trim() || u.hostname;
      return send(res, 200, { kind: 'text', title, text: type.includes('html') ? stripHtml(html) : html });
    }
    const name = decodeURIComponent(u.pathname.split('/').pop() || 'download');
    return send(res, 200, { kind: 'file', title: name, name, type, data: buf.toString('base64') });
  } catch (e) {
    return send(res, 400, { error: e?.name === 'TimeoutError' ? 'The page took too long to answer.' : (e?.message || 'Could not read that link.') });
  }
}

/* ---------- /api/talk: optional realistic talking video (D-ID) ----------
   POST {text}  -> {id}        starts a video of the avatar saying the text
   GET  ?id=... -> {status, url} status is created, started, done or error */
const DID = 'https://api.d-id.com/talks';
export async function talk(req, res) {
  if (!env.DID_API_KEY) return send(res, 404, { error: 'Talking video is not set up' });
  if (!codeOk(req)) return send(res, 401, { error: 'Access code needed', code: 'bad_code' });
  const auth = { Authorization: `Basic ${env.DID_API_KEY}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  try {
    if (req.method === 'POST') {
      if (limited(req)) return send(res, 429, { error: 'Too many requests', code: 'rate_limited' });
      const { text = '' } = await readJson(req, 20000);
      const clean = String(text).replace(/\s+/g, ' ').trim().slice(0, 900);
      if (!clean) return send(res, 400, { error: 'No text' });
      const arabic = (clean.match(/[\u0600-\u06FF]/g) || []).length > clean.length * 0.3;
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const image = env.AVATAR_IMAGE_URL || `https://${host}/assets/avatar.jpg`;
      const r = await fetch(DID, {
        method: 'POST', headers: auth, signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          source_url: image,
          script: { type: 'text', input: clean, provider: { type: 'microsoft', voice_id: arabic ? (env.DID_VOICE_AR || 'ar-EG-ShakirNeural') : (env.DID_VOICE_EN || 'en-US-GuyNeural') } },
          config: { stitch: true }
        })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return send(res, 502, { error: j.description || j.message || `D-ID error ${r.status}` });
      return send(res, 200, { id: j.id });
    }
    const id = new URL(req.url, 'http://x').searchParams.get('id') || '';
    if (!/^[\w-]{4,80}$/.test(id)) return send(res, 400, { error: 'Bad id' });
    const r = await fetch(`${DID}/${id}`, { headers: auth, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return send(res, 502, { error: j.description || `D-ID error ${r.status}` });
    return send(res, 200, { status: j.status, url: j.status === 'done' ? j.result_url : '' });
  } catch (e) {
    return send(res, 502, { error: 'The video service did not answer.' });
  }
}
