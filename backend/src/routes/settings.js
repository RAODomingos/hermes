const express = require('express');
const crypto = require('crypto');
const { query } = require('../db');
const { authRequired, adminOnly } = require('../middleware/auth');
const orkesio = require('../services/orkesio');
const { upsertConversation } = require('../services/whatsappSync');
const { MODES: SESSION_MODES, getAttendanceSettings, saveAttendanceSettings } = require('../services/attendanceSettings');
const { getAlertSettings, saveAlertSettings } = require('../services/alertSettings');

function sessionFieldsFromBody(b = {}) {
  const mode = SESSION_MODES.includes(b.sessionMode) ? b.sessionMode : null;
  let hours = b.reopenAfterHours === '' || b.reopenAfterHours === undefined ? null : Number(b.reopenAfterHours);
  if (hours !== null && (!Number.isFinite(hours) || hours < 0)) hours = null;
  return { session_mode: mode, reopen_after_hours: hours };
}

const router = express.Router();

// ---------------------------------------------------------------------------
// Configuração de SERVIDOR (nível Orkesio) vem do .env:
//   ORKESIO_SERVER_URL   ex.: https://equipe.orkesio.dev
//   ORKESIO_ADMIN_TOKEN  token de administrador do servidor (cria/lista inboxes)
// Cada conexão WhatsApp = 1 inbox, guardada em whatsapp_connections com seu
// próprio token (criado/importado pela tela de Configurações).
// ---------------------------------------------------------------------------

function serverEnv() {
  return {
    serverUrl: orkesio.normalizeBaseUrl(process.env.ORKESIO_SERVER_URL || ''),
    adminToken: (process.env.ORKESIO_ADMIN_TOKEN || '').trim(),
    webhookPublicUrl: (process.env.ORKESIO_WEBHOOK_PUBLIC_URL || '').trim().replace(/\/+$/, ''),
  };
}

function mask(secret) {
  if (!secret) return '';
  if (secret.length <= 6) return '*'.repeat(secret.length);
  return secret.slice(0, 3) + '*'.repeat(Math.max(4, secret.length - 6)) + secret.slice(-3);
}

function normalize(row = {}) {
  return {
    id: row.id,
    name: row.name || '',
    remoteName: row.remote_name || null,
    serverUrl: orkesio.normalizeBaseUrl(row.server_url || row.serverUrl || ''),
    inboxId: row.inbox_id || row.inboxId || '',
    inboxToken: row.inbox_token || row.inboxToken || '',
    adminToken: row.admin_token || row.adminToken || '',
    webhookSecret: row.webhook_secret || row.webhookSecret || '',
    webhookId: row.webhook_id || row.webhookId || null,
    enabled: row.enabled === 1 || row.enabled === true,
    autoSend: row.auto_send === 1 || row.auto_send === true || row.autoSend === true,
    departmentId: row.department_id || row.departmentId || null,
    sessionMode: row.session_mode || row.sessionMode || null,
    reopenAfterHours: row.reopen_after_hours ?? row.reopenAfterHours ?? null,
    status: row.status || 'disconnected',
    reason: row.reason || null,
    phone: row.phone || null,
    profileName: row.profile_name || null,
    profilePictureUrl: row.profile_picture_url || null,
    platform: row.platform || null,
    isBusiness: row.is_business === 1 || row.is_business === true,
    lastStatusAt: row.last_status_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function pub(c) {
  return {
    id: c.id,
    name: c.name,
    remoteName: c.remoteName,
    serverUrl: c.serverUrl,
    inboxId: c.inboxId,
    hasInboxToken: !!c.inboxToken,
    inboxTokenMasked: mask(c.inboxToken),
    hasWebhookSecret: !!c.webhookSecret,
    webhookId: c.webhookId,
    enabled: c.enabled,
    autoSend: c.autoSend,
    departmentId: c.departmentId,
    departmentName: c.departmentName || null,
    sessionMode: c.sessionMode || null,
    reopenAfterHours: c.reopenAfterHours ?? null,
    status: c.status,
    reason: c.reason,
    phone: c.phone,
    profileName: c.profileName,
    profilePictureUrl: c.profilePictureUrl,
    platform: c.platform,
    isBusiness: !!c.isBusiness,
    lastStatusAt: c.lastStatusAt,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

async function listConnections() {
  const rows = await query(`
    SELECT w.*, d.name AS department_name
    FROM whatsapp_connections w
    LEFT JOIN departments d ON d.id = w.department_id
    ORDER BY w.created_at ASC
  `);
  return rows.map((r) => ({ ...normalize(r), departmentName: r.department_name || null }));
}

async function getConnectionById(id) {
  const rows = await query(`
    SELECT w.*, d.name AS department_name
    FROM whatsapp_connections w
    LEFT JOIN departments d ON d.id = w.department_id
    WHERE w.id = :id LIMIT 1
  `, { id });
  if (!rows.length) return null;
  return { ...normalize(rows[0]), departmentName: rows[0].department_name || null };
}

async function findConnectionByInbox(serverUrl, inboxId) {
  if (!inboxId) return null;
  const where = serverUrl
    ? 'WHERE inbox_id = :inbox_id AND server_url = :server_url'
    : 'WHERE inbox_id = :inbox_id';
  const params = { inbox_id: inboxId };
  if (serverUrl) params.server_url = orkesio.normalizeBaseUrl(serverUrl);
  const rows = await query(`SELECT * FROM whatsapp_connections ${where} ORDER BY created_at ASC LIMIT 1`, params);
  return rows[0] ? normalize(rows[0]) : null;
}

// Atualiza o cache de status (colunas espelho do GET /inbox/status e do evento inbox.status)
async function cacheStatus(conn, remote) {
  if (!remote) return conn;
  const patch = {
    id: conn.id,
    status: remote.status || conn.status || 'disconnected',
    reason: remote.reason || null,
    phone: remote.phone || null,
    profile_name: remote.profile_name || null,
    profile_picture_url: remote.profile_picture_url || null,
    platform: remote.platform || null,
    remote_name: remote.name || conn.remoteName || null,
    is_business: remote.is_business ? 1 : 0,
  };
  await query(
    `UPDATE whatsapp_connections SET
       status=:status, reason=:reason, phone=:phone, profile_name=:profile_name,
       profile_picture_url=:profile_picture_url, platform=:platform, remote_name=:remote_name,
       is_business=:is_business, last_status_at=NOW()
     WHERE id=:id`,
    patch
  );
  return getConnectionById(conn.id);
}

// Resolve qual conexão deve enviar/responder por uma conversa.
async function resolveConnectionForConversation(conversation) {
  if (conversation?.whatsapp_connection_id) {
    const c = await getConnectionById(conversation.whatsapp_connection_id);
    if (c && c.enabled) return c;
  }
  if (conversation?.department_id) {
    const rows = await query(
      'SELECT * FROM whatsapp_connections WHERE enabled=1 AND department_id=:department_id ORDER BY created_at ASC LIMIT 1',
      { department_id: conversation.department_id }
    );
    if (rows[0]) return normalize(rows[0]);
  }
  const rows = await query(
    'SELECT * FROM whatsapp_connections WHERE enabled=1 ORDER BY created_at ASC LIMIT 1'
  );
  return rows[0] ? normalize(rows[0]) : null;
}

function slugify(text) {
  const s = String(text || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || `inbox-${crypto.randomUUID().slice(0, 6)}`;
}

function asyncHandler(fn) {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      const status = err.status || 400;
      res.status(status).json({ ok: false, error: err.message, code: err.code || null, field: err.field || null, upstreamStatus: err.upstreamStatus || null, data: err.data || null });
    }
  };
}

async function withConnection(req, res, fn) {
  const conn = await getConnectionById(req.params.id);
  if (!conn) return res.status(404).json({ ok: false, error: 'Conexão não encontrada.' });
  try {
    const data = await fn(conn);
    res.json({ ok: true, data, connection: pub(conn) });
  } catch (err) {
    res.status(err.status || 400).json({ ok: false, error: err.message, code: err.code || null, upstreamStatus: err.upstreamStatus || null, data: err.data || null });
  }
}

// ------------------------------- rotas ------------------------------------

router.get('/whatsapp/server', authRequired, adminOnly, async (_req, res) => {
  const env = serverEnv();
  res.json({
    serverUrl: env.serverUrl,
    hasAdminToken: !!env.adminToken,
    adminTokenMasked: mask(env.adminToken),
    webhookPublicUrl: env.webhookPublicUrl || null,
  });
});

router.get('/whatsapp/connections-public', authRequired, async (_req, res) => {
  const items = await listConnections();
  res.json(items.map((c) => ({
    id: c.id, name: c.name, departmentId: c.departmentId, enabled: c.enabled, status: c.status, phone: c.phone,
  })));
});

router.get('/whatsapp/connections', authRequired, adminOnly, async (_req, res) => {
  res.json((await listConnections()).map(pub));
});

// Lista inboxes que já existem no servidor Orkesio (via admintoken do .env)
router.get('/whatsapp/remote-inboxes', authRequired, adminOnly, asyncHandler(async (_req, res) => {
  const env = serverEnv();
  const data = await orkesio.adminListInboxes(env.serverUrl, env.adminToken);
  const list = Array.isArray(data) ? data : (data?.inboxes || data?.data || []);
  res.json(list.map((i) => ({
    id: i.id, name: i.name, status: i.status, phone: i.phone || null,
    profileName: i.profile_name || null, hasToken: !!i.token, token: i.token || null,
    channel: i.channel || null,
  })));
}));

// 1) Criar conexão nova: cria a inbox no Orkesio (admintoken) e guarda id+token aqui
router.post('/whatsapp/connections/create-inbox', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const env = serverEnv();
  const b = req.body || {};
  const label = String(b.name || '').trim();
  if (!label) return res.status(400).json({ error: 'Nome da conexão é obrigatório.' });

  const remote = await orkesio.adminCreateInbox(env.serverUrl, env.adminToken, {
    name: slugify(b.remoteName || label),
    system_name: b.systemName || 'ChatZap',
    admin_field_01: b.adminField01 || undefined,
  });
  if (!remote?.id || !remote?.token) {
    return res.status(502).json({ error: 'Orkesio não retornou id/token da inbox criada.' });
  }

  const conn = {
    id: crypto.randomUUID(),
    name: label,
    remote_name: remote.name || slugify(label),
    server_url: env.serverUrl,
    inbox_id: remote.id,
    inbox_token: remote.token,
    admin_token: null,
    webhook_secret: null,
    enabled: b.enabled === false ? 0 : 1,
    auto_send: b.autoSend === false ? 0 : 1,
    department_id: b.departmentId || null,
    ...sessionFieldsFromBody(b),
    status: remote.status || 'disconnected',
  };
  await query(
    `INSERT INTO whatsapp_connections (id,name,remote_name,server_url,inbox_id,inbox_token,admin_token,webhook_secret,enabled,auto_send,department_id,session_mode,reopen_after_hours,status)
     VALUES (:id,:name,:remote_name,:server_url,:inbox_id,:inbox_token,:admin_token,:webhook_secret,:enabled,:auto_send,:department_id,:session_mode,:reopen_after_hours,:status)`,
    conn
  );
  res.status(201).json(pub(await getConnectionById(conn.id)));
}));

// 2) Importar inbox que já existe no Orkesio (id + token dela)
router.post('/whatsapp/connections/import', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const env = serverEnv();
  const b = req.body || {};
  const serverUrl = orkesio.normalizeBaseUrl(b.serverUrl || env.serverUrl);
  const inboxId = String(b.inboxId || '').trim();
  const inboxToken = String(b.inboxToken || '').trim();
  if (!serverUrl) return res.status(400).json({ error: 'Server URL não configurada (ORKESIO_SERVER_URL no .env).' });
  if (!inboxId || !inboxToken) return res.status(400).json({ error: 'Inbox ID e token da inbox são obrigatórios.' });

  const dup = await findConnectionByInbox(serverUrl, inboxId);
  if (dup) return res.status(409).json({ error: `Esta inbox já está cadastrada como "${dup.name}".` });

  const conn = {
    id: crypto.randomUUID(),
    name: String(b.name || '').trim() || `WhatsApp ${inboxId}`,
    server_url: serverUrl,
    inbox_id: inboxId,
    inbox_token: inboxToken,
    admin_token: null,
    webhook_secret: (b.webhookSecret || '').trim() || null,
    enabled: b.enabled === false ? 0 : 1,
    auto_send: b.autoSend === false ? 0 : 1,
    department_id: b.departmentId || null,
    ...sessionFieldsFromBody(b),
    status: 'disconnected',
  };
  await query(
    `INSERT INTO whatsapp_connections (id,name,server_url,inbox_id,inbox_token,admin_token,webhook_secret,enabled,auto_send,department_id,session_mode,reopen_after_hours,status)
     VALUES (:id,:name,:server_url,:inbox_id,:inbox_token,:admin_token,:webhook_secret,:enabled,:auto_send,:department_id,:session_mode,:reopen_after_hours,:status)`,
    conn
  );
  res.status(201).json(pub(await getConnectionById(conn.id)));
}));

router.put('/whatsapp/connections/:id', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const existing = await getConnectionById(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Conexão não encontrada.' });
  const b = req.body || {};
  const next = {
    id: existing.id,
    name: b.name !== undefined ? String(b.name).trim() : existing.name,
    inbox_token: b.inboxToken ? String(b.inboxToken).trim() : existing.inboxToken,
    webhook_secret: b.webhookSecret !== undefined ? (String(b.webhookSecret).trim() || null) : (existing.webhookSecret || null),
    enabled: b.enabled !== undefined ? (b.enabled ? 1 : 0) : (existing.enabled ? 1 : 0),
    auto_send: b.autoSend !== undefined ? (b.autoSend ? 1 : 0) : (existing.autoSend ? 1 : 0),
    department_id: b.departmentId !== undefined ? (b.departmentId || null) : existing.departmentId,
    session_mode: b.sessionMode !== undefined ? (SESSION_MODES.includes(b.sessionMode) ? b.sessionMode : null) : (existing.sessionMode || null),
    reopen_after_hours: b.reopenAfterHours !== undefined
      ? (b.reopenAfterHours === '' || b.reopenAfterHours === null ? null : Number(b.reopenAfterHours))
      : (existing.reopenAfterHours ?? null),
  };
  if (!next.name) return res.status(400).json({ error: 'Nome da conexão é obrigatório.' });
  if (next.reopen_after_hours !== null && (!Number.isFinite(next.reopen_after_hours) || next.reopen_after_hours < 0)) {
    return res.status(400).json({ error: 'Reabrir após (horas) inválido.' });
  }
  await query(
    `UPDATE whatsapp_connections SET name=:name, inbox_token=:inbox_token, webhook_secret=:webhook_secret,
       enabled=:enabled, auto_send=:auto_send, department_id=:department_id,
       session_mode=:session_mode, reopen_after_hours=:reopen_after_hours WHERE id=:id`,
    next
  );
  res.json(pub(await getConnectionById(req.params.id)));
}));

router.delete('/whatsapp/connections/:id', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const existing = await getConnectionById(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Conexão não encontrada.' });
  // Apenas remove o cadastro local (não apaga a inbox no Orkesio).
  await query('UPDATE conversations SET whatsapp_connection_id = NULL WHERE whatsapp_connection_id = :id', { id: req.params.id });
  await query('DELETE FROM whatsapp_connections WHERE id = :id', { id: req.params.id });
  res.json({ success: true });
}));

router.post('/whatsapp/connections/:id/test', authRequired, adminOnly, (req, res) =>
  withConnection(req, res, (conn) => orkesio.getMe(conn)));

router.post('/whatsapp/connections/:id/connect', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const conn = await getConnectionById(req.params.id);
  if (!conn) return res.status(404).json({ error: 'Conexão não encontrada.' });
  const data = await orkesio.connectInbox(conn, {
    phone: req.body?.phone || undefined,
    history_days: req.body?.historyDays ?? req.body?.history_days,
    system_name: req.body?.systemName || 'ChatZap',
  });
  const updated = await cacheStatus(conn, data);
  res.json({ ok: true, data, connection: pub(updated) });
}));

router.get('/whatsapp/connections/:id/status', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const conn = await getConnectionById(req.params.id);
  if (!conn) return res.status(404).json({ error: 'Conexão não encontrada.' });
  const data = await orkesio.getInboxStatus(conn);
  const updated = await cacheStatus(conn, data);
  res.json({ ok: true, data, connection: pub(updated) });
}));

router.post('/whatsapp/connections/:id/disconnect', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const conn = await getConnectionById(req.params.id);
  if (!conn) return res.status(404).json({ error: 'Conexão não encontrada.' });
  const data = await orkesio.disconnectInbox(conn);
  const updated = await cacheStatus(conn, data);
  res.json({ ok: true, data, connection: pub(updated) });
}));

router.post('/whatsapp/connections/:id/reset', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const conn = await getConnectionById(req.params.id);
  if (!conn) return res.status(404).json({ error: 'Conexão não encontrada.' });
  const data = await orkesio.resetInbox(conn);
  res.json({ ok: true, data });
}));

// Registra/atualiza o webhook DESTA inbox apontando para o nosso receptor.
// Docs: POST /webhooks {name,url,events,retries} -> 201 com secret inteiro (guardar!).
router.post('/whatsapp/connections/:id/webhook/register', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const conn = await getConnectionById(req.params.id);
  if (!conn) return res.status(404).json({ error: 'Conex?o n?o encontrada.' });
  const env = serverEnv();
  // Prefere URL enviada pelo frontend (conhece a origem p?blica real: ngrok/dom?nio).
  const bodyUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  let url;
  if (bodyUrl && /^https?:\/\//i.test(bodyUrl)) {
    const u = new URL(bodyUrl);
    u.searchParams.set('connectionId', conn.id);
    url = u.toString();
  } else {
    const urlBase = env.webhookPublicUrl || `${req.protocol}://${req.get('host')}/api/webhooks/orkesio`;
    url = `${urlBase}${urlBase.includes('?') ? '&' : '?'}connectionId=${encodeURIComponent(conn.id)}`;
  }

  const isNgrok = /\.ngrok(-free)?\.(dev|app|io)/.test(url);
  const created = await orkesio.createWebhook(conn, {
    url,
    name: 'ChatZap CRM',
    headers: isNgrok ? { 'ngrok-skip-browser-warning': 'true' } : undefined,
  });
  // 201 traz o secret inteiro; 200 (mesma URL) traz mascarado -> manter o guardado.
  const secret = created?.secret && !/[*?]/.test(String(created.secret)) ? created.secret : conn.webhookSecret;
  await query(
    'UPDATE whatsapp_connections SET webhook_id = :webhook_id, webhook_secret = :webhook_secret WHERE id = :id',
    { webhook_id: created?.id || conn.webhookId, webhook_secret: secret || null, id: conn.id }
  );
  const isLocal = /localhost|127\.0\.0\.1|192\.168\.|10\.\d+\./.test(url);
  res.json({
    ok: true,
    data: created,
    connection: pub(await getConnectionById(conn.id)),
    warning: isLocal
      ? 'URL local: o Orkesio recusa endere?os privados. Para receber eventos, exponha com HTTPS p?blico (ngrok/dom?nio) ou configure ORKESIO_WEBHOOK_PUBLIC_URL no .env.'
      : undefined,
    webhookUrl: url,
  });
}));

router.get('/whatsapp/connections/:id/webhooks', authRequired, adminOnly, (req, res) =>
  withConnection(req, res, (conn) => orkesio.listWebhooks(conn)));

// Importa a lista de conversas atuais da inbox (GET /chats) para o CRM local.
router.post('/whatsapp/connections/:id/sync-chats', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const conn = await getConnectionById(req.params.id);
  if (!conn) return res.status(404).json({ error: 'Conexão não encontrada.' });
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const data = await orkesio.listChats(conn, { limit });
  const chats = data?.chats || [];
  let imported = 0;
  for (const chat of chats) {
    const preview = chat.last_message_preview || '';
    const before = await query(
      'SELECT id FROM conversations WHERE whatsapp_connection_id = :cid AND external_chat_id = :ext LIMIT 1',
      { cid: conn.id, ext: chat.id }
    );
    await upsertConversation({
      connection: conn,
      chat,
      msg: null,
      previewText: preview || undefined,
      lastAt: chat.last_message_at || undefined,
      reuseLatestDirectly: true,
    });
    // reflete não-lidas vindas do WhatsApp
    const after = await query(
      'SELECT id FROM conversations WHERE whatsapp_connection_id = :cid AND external_chat_id = :ext LIMIT 1',
      { cid: conn.id, ext: chat.id }
    );
    if (after.length && chat.unread_count) {
      await query('UPDATE conversations SET unread = :unread WHERE id = :id', { unread: Number(chat.unread_count) || 0, id: after[0].id });
    }
    if (!before.length) imported += 1;
  }
  res.json({ ok: true, total: chats.length, imported });
}));

// Configurações globais de atendimento (política de conversa)
router.get('/attendance', authRequired, asyncHandler(async (_req, res) => {
  res.json(await getAttendanceSettings());
}));

router.put('/attendance', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const { mode, reopenAfterHours } = req.body || {};
  if (mode !== undefined && !SESSION_MODES.includes(mode)) {
    return res.status(400).json({ error: 'Modo inválido. Use unique, reopen_2h ou continuous.' });
  }
  const saved = await saveAttendanceSettings({ mode, reopenAfterHours });
  res.json(saved);
}));

// Alertas gerais (som ao receber + tempos de amarelo/vermelho sem resposta) — valem para todos;
// leitura para qualquer usuário logado, alteração só admin (como a política de atendimento)
router.get('/alerts', authRequired, asyncHandler(async (_req, res) => {
  res.json(await getAlertSettings());
}));

router.put('/alerts', authRequired, adminOnly, asyncHandler(async (req, res) => {
  const { soundEnabled, yellowAfterMinutes, redAfterMinutes } = req.body || {};
  const saved = await saveAlertSettings({ soundEnabled, yellowAfterMinutes, redAfterMinutes });
  res.json(saved);
}));

module.exports = router;
module.exports.listConnections = listConnections;
module.exports.getConnectionById = getConnectionById;
module.exports.findConnectionByInbox = findConnectionByInbox;
module.exports.resolveConnectionForConversation = resolveConnectionForConversation;
module.exports.cacheStatus = cacheStatus;
module.exports.serverEnv = serverEnv;
module.exports.publicConnection = pub;
