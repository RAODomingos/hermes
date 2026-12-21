// Cliente da API Orkesio (WhatsApp Web) — https://orkesio.com/docs/
// Modelo da API:
// - Servidor (server): URL base (https://<subdominio>.orkesio.dev) + admintoken (nível servidor)
// - Inbox: 1 número do WhatsApp = 1 inbox. Criada via POST /inbox/create (admintoken),
//   retorna { id, token }. A partir daí tudo usa headers token (da inbox) + inboxid.
// - Conexão: POST /inbox/connect (QR ou {phone} p/ código), GET /inbox/status (poll), POST /inbox/disconnect
// - Mensagens: POST /messages {to,type,text,...}, GET /messages?chat_id=..., GET /chats
// - Webhooks: POST /webhooks (token+inboxid), entregas assinadas (Standard Webhooks/HMAC)

function normalizeBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

class OrkesioError extends Error {
  constructor(message, { status = 400, code = null, field = null, data = null, upstreamStatus = null } = {}) {
    super(message);
    this.name = 'OrkesioError';
    // status = HTTP que devolvemos ao frontend; upstreamStatus = HTTP original da Orkesio.
    // NUNCA repassar 401 da Orkesio: o frontend trata 401 como sessão expirada e desloga.
    this.status = status;
    this.upstreamStatus = upstreamStatus;
    this.code = code;
    this.field = field;
    this.data = data;
  }
}

// Traduz o HTTP da Orkesio para o HTTP da nossa API:
// 400 (requisição) e 409 (conflito) passam; 429 passa; o resto (401/403/5xx) vira 502.
function mapUpstreamStatus(upstream) {
  if (upstream === 400 || upstream === 409 || upstream === 429) return upstream;
  return 502;
}

async function request(baseUrl, path, { method = 'GET', headers = {}, body, query, timeoutMs = 30000 } = {}) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) throw new OrkesioError('Server URL do Orkesio não configurada.', { code: 'invalid_request' });

  let url = `${base}${path}`;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
    const s = qs.toString();
    if (s) url += `?${s}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new OrkesioError('Tempo limite ao chamar a Orkesio.', { code: 'unavailable', status: 504 });
    }
    throw new OrkesioError(`Falha de conexão com a Orkesio: ${err.message}`, { code: 'unavailable', status: 503 });
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
  }
  if (!res.ok) {
    throw new OrkesioError(data?.message || data?.error || `Erro HTTP ${res.status} na Orkesio.`, {
      status: mapUpstreamStatus(res.status),
      upstreamStatus: res.status,
      code: data?.error || null,
      field: data?.field || null,
      data,
    });
  }
  return data;
}

// ---------- nível servidor (admintoken) ----------
function adminHeaders(adminToken) {
  if (!adminToken) throw new OrkesioError('Admin token não configurado (ORKESIO_ADMIN_TOKEN no .env).', { code: 'not_configured', status: 400 });
  return { admintoken: adminToken };
}

async function adminListInboxes(serverUrl, adminToken) {
  return request(serverUrl, '/inbox/all', { headers: adminHeaders(adminToken) });
}

async function adminCreateInbox(serverUrl, adminToken, { name, system_name, admin_field_01, admin_field_02, proxy } = {}) {
  const body = { name };
  if (system_name) body.system_name = system_name;
  if (admin_field_01) body.admin_field_01 = admin_field_01;
  if (admin_field_02) body.admin_field_02 = admin_field_02;
  if (proxy) body.proxy = proxy;
  return request(serverUrl, '/inbox/create', { method: 'POST', headers: adminHeaders(adminToken), body });
}

// ---------- nível inbox (token + inboxid) ----------
function inboxHeaders(conn) {
  if (!conn?.inboxToken) throw new OrkesioError('Token da inbox não configurado para esta conexão.', { code: 'not_configured', status: 400 });
  const h = { token: conn.inboxToken };
  if (conn.inboxId) h.inboxid = conn.inboxId;
  return h;
}

function inboxRequest(conn, path, opts = {}) {
  return request(conn.serverUrl, path, { ...opts, headers: { ...inboxHeaders(conn), ...(opts.headers || {}) } });
}

async function getMe(conn) {
  return inboxRequest(conn, '/access/me', { method: 'GET' });
}

async function connectInbox(conn, { phone, history_days, system_name, browser } = {}) {
  const body = {};
  if (phone) body.phone = String(phone).replace(/\D/g, '');
  if (history_days !== undefined && history_days !== null && history_days !== '') body.history_days = Number(history_days);
  if (system_name) body.system_name = system_name;
  if (browser) body.browser = browser;
  return inboxRequest(conn, '/inbox/connect', { method: 'POST', body: Object.keys(body).length ? body : undefined });
}

async function getInboxStatus(conn) {
  return inboxRequest(conn, '/inbox/status', { method: 'GET' });
}

async function disconnectInbox(conn) {
  return inboxRequest(conn, '/inbox/disconnect', { method: 'POST' });
}

async function resetInbox(conn) {
  return inboxRequest(conn, '/inbox/reset', { method: 'POST' });
}

async function sendText(conn, { to, text, track_source = 'chatzap_crm', track_id, reply_to } = {}) {
  return sendMessage(conn, { to, type: 'text', text, track_source, track_id, reply_to });
}

// POST /messages genérico (texto e mídia). Campos do formato vão na raiz do corpo:
// media: {type:'image'|'video'|'audio'|'voice'|'document'|'sticker', url|base64, text(legenda), mime_type, filename}
async function sendMessage(conn, { to, type = 'text', text, base64, url, mime_type, filename, contacts, track_source = 'chatzap_crm', track_id, reply_to } = {}) {
  const body = { to, type, track_source };
  if (text) body.text = text;
  if (base64) body.base64 = base64;
  if (url) body.url = url;
  if (mime_type) body.mime_type = mime_type;
  if (filename) body.filename = filename;
  if (contacts) body.contacts = contacts;
  if (track_id) body.track_id = track_id;
  if (reply_to) body.reply_to = reply_to;
  // async:false -> resposta traz o resultado (sent/pending) ou o erro na hora,
  // em vez de apenas "queued" (docs: POST /messages, options.async)
  body.options = { async: false };
  return inboxRequest(conn, '/messages', { method: 'POST', body });
}

// PATCH /messages {message_id, text} — WhatsApp aceita até 15 min após o envio.
async function editMessage(conn, { message_id, text }) {
  return inboxRequest(conn, '/messages', { method: 'PATCH', body: { message_id: String(message_id), text } });
}

// DELETE /messages/{message_id} — apagar para todos (responde 204, sem corpo).
async function deleteMessage(conn, messageId) {
  await inboxRequest(conn, `/messages/${encodeURIComponent(String(messageId))}`, { method: 'DELETE' });
  return { deleted: true };
}

// POST /messages/pin {message_id, pin?, duration_days?: 1|7|30}
async function pinMessage(conn, { message_id, pin = true, duration_days } = {}) {
  const body = { message_id: String(message_id), pin };
  if (pin && duration_days) body.duration_days = Number(duration_days);
  return inboxRequest(conn, '/messages/pin', { method: 'POST', body });
}

// POST /messages/reactions {message_id, emoji} — emoji "" tira a reação da inbox
async function reactMessage(conn, { message_id, emoji }) {
  return inboxRequest(conn, '/messages/reactions', { method: 'POST', body: { message_id: String(message_id), emoji: emoji || '' } });
}

// POST /messages/media {message_id, item?, transcribe?} -> {url (48h, sem token), mime_type}
async function downloadMedia(conn, { message_id, item, transcribe } = {}) {
  const body = { message_id: String(message_id) };
  if (item) body.item = item;
  if (transcribe) body.transcribe = true;
  return inboxRequest(conn, '/messages/media', { method: 'POST', body });
}

async function listChats(conn, { limit = 50, cursor, search } = {}) {
  return inboxRequest(conn, '/chats', { method: 'GET', query: { limit, cursor, search, sort: '-last_message_at' } });
}

// GET /chats/{chat_id}/picture -> { url } (link temporário; null quando não há foto visível)
async function getChatPicture(conn, { chat_id, size = 'preview', force = false } = {}) {
  return inboxRequest(conn, `/chats/${encodeURIComponent(String(chat_id))}/picture`, {
    method: 'GET',
    query: { size, ...(force ? { force: 'true' } : {}) },
  });
}

// POST /chats/presence {chat_id, state: typing|recording|paused, duration_ms} -> 202 sem corpo
async function sendChatPresence(conn, { chat_id, state, duration_ms } = {}) {
  const body = { chat_id: String(chat_id), state };
  if (duration_ms) body.duration_ms = Number(duration_ms);
  return inboxRequest(conn, '/chats/presence', { method: 'POST', body });
}

async function listMessages(conn, { chat_id, limit = 50, cursor, after, category = 'conversation' } = {}) {
  return inboxRequest(conn, '/messages', { method: 'GET', query: { chat_id, limit, cursor, after, category } });
}

const WEBHOOK_EVENTS = [
  'message.received',
  'message.sent',
  'message.status',
  'message.failed',
  'message.updated',
  'inbox.status',
  'history.batch',
  'history.completed',
  'chat.updated',
];

async function createWebhook(conn, { url, events = WEBHOOK_EVENTS, name = 'ChatZap CRM', retries = 3, headers } = {}) {
  const body = { name, url, events, retries, format: 'orkesio' };
  // ngrok free exibe página de aviso a navegadores; esse header pula o interstitial.
  if (headers && Object.keys(headers).length) body.headers = headers;
  return inboxRequest(conn, '/webhooks', { method: 'POST', body });
}

async function listWebhooks(conn) {
  return inboxRequest(conn, '/webhooks', { method: 'GET' });
}

module.exports = {
  OrkesioError,
  normalizeBaseUrl,
  adminListInboxes,
  adminCreateInbox,
  getMe,
  connectInbox,
  getInboxStatus,
  disconnectInbox,
  resetInbox,
  sendText,
  sendMessage,
  editMessage,
  deleteMessage,
  pinMessage,
  reactMessage,
  downloadMedia,
  listChats,
  listMessages,
  getChatPicture,
  sendChatPresence,
  createWebhook,
  listWebhooks,
  WEBHOOK_EVENTS,
};
