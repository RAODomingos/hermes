const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const { query } = require('../db');
const { authRequired, JWT_SECRET } = require('../middleware/auth');
const { resolveConnectionForConversation, getConnectionById } = require('./settings');
const orkesio = require('../services/orkesio');
const { ingestOrkesioMessage, ensureMediaUrl, MEDIA_TYPES } = require('../services/whatsappSync');

const UPLOADS_DIR = path.join(__dirname, '..', '..', 'uploads');
const MEDIA_SEND_TYPES = ['image', 'video', 'audio', 'voice', 'document', 'sticker'];
const MAX_BASE64_BYTES = 24 * 1024 * 1024;

function mapMessage(m) {
  const isLocalFile = m.media_url && !/^https?:\/\//i.test(m.media_url);
  return {
    id: m.id,
    conversationId: m.conversation_id,
    sender: m.sender,
    senderName: m.sender_name,
    text: m.text,
    timestamp: m.timestamp,
    externalStatus: m.external_status || null,
    waType: m.wa_type || 'text',
    mediaUrl: isLocalFile ? `/conversations/media/${m.id}` : (m.media_url || null),
    isLocalMedia: !!isLocalFile,
    mimeType: m.mime_type || null,
    filename: m.filename || null,
    mediaSize: m.media_size ? Number(m.media_size) : null,
    pinned: !!m.pinned,
    pinnedUntil: m.pinned_until || null,
    editedAt: m.edited_at || null,
    deleted: !!m.deleted,
  };
}

function mediaPlaceholder(type) {
  return {
    image: '[Foto]', video: '[Vídeo]', video_note: '[Vídeo]', audio: '[Áudio]', voice: '[Áudio]',
    document: '[Documento]', sticker: '[Figurinha]',
  }[type] || '[Arquivo]';
}

function extFrom(filename, mime) {
  const fromName = path.extname(String(filename || '')).replace(/^\./, '').toLowerCase();
  if (fromName && /^[a-z0-9]{1,10}$/.test(fromName)) return fromName;
  const map = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov',
    'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/webm': 'webm',
  };
  return map[mime] || 'bin';
}

async function findMessage(conversationId, messageId) {
  const rows = await query(
    'SELECT * FROM messages WHERE id = :id AND conversation_id = :cid LIMIT 1',
    { id: messageId, cid: conversationId }
  );
  return rows[0] || null;
}

function deleteLocalFile(messageRow) {
  if (!messageRow?.media_url || /^https?:\/\//i.test(messageRow.media_url)) return;
  const file = path.join(UPLOADS_DIR, path.basename(messageRow.media_url));
  fs.promises.unlink(file).catch(() => {});
}

const router = express.Router();

function mapConversation(row) {
  return {
    id: row.id,
    contactName: row.contact_name,
    contactPhone: row.contact_phone,
    departmentId: row.department_id,
    assignedTo: row.assigned_to,
    status: row.status,
    lastMessage: row.last_message || '',
    lastMessageAt: row.last_message_at,
    unread: Number(row.unread || 0),
    createdAt: row.created_at,
    departmentName: row.department_name || null,
    departmentColor: row.department_color || null,
    assigneeName: row.assignee_name || null,
    whatsappConnectionId: row.whatsapp_connection_id || null,
    whatsappConnectionName: row.whatsapp_connection_name || null,
    externalChatId: row.external_chat_id || null,
  };
}

const baseSelect = `
  SELECT c.*, d.name AS department_name, d.color AS department_color, u.name AS assignee_name,
         w.name AS whatsapp_connection_name
  FROM conversations c
  LEFT JOIN departments d ON d.id = c.department_id
  LEFT JOIN users u ON u.id = c.assigned_to
  LEFT JOIN whatsapp_connections w ON w.id = c.whatsapp_connection_id
`;

// Arquivo local enviado pelo CRM (upload). Aceita Bearer OU ?token= (img/audio/video não mandam header).
// Registrada antes das rotas /:id para "media" não ser capturado como id de conversa.
router.get('/media/:messageId', async (req, res) => {
  try {
    const header = req.headers.authorization || '';
    const token = (header.startsWith('Bearer ') ? header.slice(7) : '') || String(req.query.token || '');
    if (!token) return res.status(401).json({ error: 'Token não informado.', code: 'unauthorized' });
    jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Token inválido.', code: 'unauthorized' });
  }
  const rows = await query('SELECT id, media_url, mime_type, filename, deleted FROM messages WHERE id = :id LIMIT 1', { id: req.params.messageId });
  const row = rows[0];
  if (!row || !row.media_url || /^https?:\/\//i.test(row.media_url)) {
    return res.status(404).json({ error: 'Arquivo não encontrado.' });
  }
  const filePath = path.join(UPLOADS_DIR, path.basename(row.media_url));
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Arquivo não encontrado.' });
  res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${String(row.filename || path.basename(filePath)).replace(/"/g, '')}"`);
  return res.sendFile(filePath);
});

router.get('/', authRequired, async (req, res) => {
  const { status, departmentId, departmentIds, q, assignedTo, whatsappConnectionId } = req.query;
  const where = [];
  const params = {};

  if (status) { where.push('c.status = :status'); params.status = status; }
  if (departmentIds) {
    // multi-setor: ?departmentIds=id1,id2,id3
    const ids = String(departmentIds).split(',').map((s) => s.trim()).filter(Boolean);
    if (ids.length) {
      ids.forEach((id, i) => { params[`dept${i}`] = id; });
      where.push(`c.department_id IN (${ids.map((_, i) => `:dept${i}`).join(',')})`);
    }
  } else if (departmentId) {
    where.push('c.department_id = :departmentId'); params.departmentId = departmentId;
  }
  if (whatsappConnectionId) { where.push('c.whatsapp_connection_id = :whatsappConnectionId'); params.whatsappConnectionId = whatsappConnectionId; }
  if (assignedTo === 'me') { where.push('c.assigned_to = :assignedTo'); params.assignedTo = req.user.id; }
  else if (assignedTo) { where.push('c.assigned_to = :assignedTo'); params.assignedTo = assignedTo; }
  if (q) {
    where.push('(LOWER(c.contact_name) LIKE :q OR LOWER(c.contact_phone) LIKE :q OR LOWER(c.last_message) LIKE :q)');
    params.q = `%${String(q).toLowerCase()}%`;
  }

  const sql = `${baseSelect} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`;
  const rows = await query(sql, params);
  res.json(rows.map(mapConversation));
});

router.get('/:id', authRequired, async (req, res) => {
  const rows = await query(`${baseSelect} WHERE c.id = :id LIMIT 1`, { id: req.params.id });
  if (rows.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  res.json(mapConversation(rows[0]));
});

router.post('/', authRequired, async (req, res) => {
  const { contactName, contactPhone, departmentId, whatsappConnectionId } = req.body || {};
  if (!contactName || !contactPhone) {
    return res.status(400).json({ error: 'Nome e telefone do contato são obrigatórios.' });
  }
  let finalDepartmentId = departmentId || null;
  if (whatsappConnectionId && !finalDepartmentId) {
    const conn = await getConnectionById(whatsappConnectionId);
    if (conn?.departmentId) finalDepartmentId = conn.departmentId;
  }
  const id = crypto.randomUUID();
  await query(
    `INSERT INTO conversations (id, contact_name, contact_phone, department_id, assigned_to, status, last_message, last_message_at, unread, whatsapp_connection_id)
     VALUES (:id, :contact_name, :contact_phone, :department_id, NULL, 'open', '', NOW(), 0, :whatsapp_connection_id)`,
    {
      id,
      contact_name: String(contactName).trim(),
      contact_phone: String(contactPhone).trim(),
      department_id: finalDepartmentId,
      whatsapp_connection_id: whatsappConnectionId || null,
    }
  );
  const rows = await query(`${baseSelect} WHERE c.id = :id LIMIT 1`, { id });
  res.status(201).json(mapConversation(rows[0]));
});

router.patch('/:id', authRequired, async (req, res) => {
  const existing = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (existing.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });

  const { status, departmentId, assignedTo, unread, whatsappConnectionId } = req.body || {};
  const fields = [];
  const params = { id: req.params.id };

  if (status !== undefined) { fields.push('status = :status'); params.status = status; }
  if (departmentId !== undefined) { fields.push('department_id = :department_id'); params.department_id = departmentId || null; }
  if (assignedTo !== undefined) { fields.push('assigned_to = :assigned_to'); params.assigned_to = assignedTo || null; }
  if (unread !== undefined) { fields.push('unread = :unread'); params.unread = Number(unread); }
  if (whatsappConnectionId !== undefined) { fields.push('whatsapp_connection_id = :whatsapp_connection_id'); params.whatsapp_connection_id = whatsappConnectionId || null; }

  if (fields.length > 0) {
    await query(`UPDATE conversations SET ${fields.join(', ')} WHERE id = :id`, params);
  }

  const rows = await query(`${baseSelect} WHERE c.id = :id LIMIT 1`, { id: req.params.id });
  res.json(mapConversation(rows[0]));
});

router.get('/:id/messages', authRequired, async (req, res) => {
  const conv = await query('SELECT id, unread FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (conv.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });

  const messages = await query(
    `SELECT id, conversation_id, sender, sender_name, text, timestamp, external_message_id, external_status,
            wa_type, media_url, mime_type, filename, media_size, pinned, pinned_until, edited_at, deleted
     FROM messages WHERE conversation_id = :id ORDER BY timestamp ASC`,
    { id: req.params.id }
  );

  if (Number(conv[0].unread) > 0) {
    await query('UPDATE conversations SET unread = 0 WHERE id = :id', { id: req.params.id });
  }

  res.json(messages.map(mapMessage));
});

router.post('/:id/messages', authRequired, async (req, res) => {
  const convRows = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (convRows.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const conv = convRows[0];

  const body = req.body || {};
  const text = body.text ? String(body.text).trim() : '';
  const requestedType = body.type || 'text';
  const isMedia = MEDIA_SEND_TYPES.includes(requestedType);
  const base64Raw = body.base64 ? String(body.base64).replace(/^data:[^;,]+;base64,/, '') : null;
  const remoteUrl = body.url ? String(body.url).trim() : null;

  if (!isMedia && !text) {
    return res.status(400).json({ error: 'Mensagem não pode ser vazia.' });
  }
  if (requestedType !== 'text' && !isMedia) {
    return res.status(400).json({ error: `Tipo de mensagem não suportado: ${requestedType}` });
  }
  if (isMedia && !base64Raw && !remoteUrl) {
    return res.status(400).json({ error: 'Arquivo não informado (base64 ou url).' });
  }

  const msgId = crypto.randomUUID();
  let mediaFileName = null;
  let mediaSize = null;
  const mimeType = body.mimeType ? String(body.mimeType) : null;
  const filename = body.filename ? String(body.filename) : null;

  if (base64Raw) {
    const buffer = Buffer.from(base64Raw, 'base64');
    if (buffer.length > MAX_BASE64_BYTES) {
      return res.status(400).json({ error: 'Arquivo grande demais para envio em base64 (máx. ~24MB). Use um arquivo menor.' });
    }
    mediaSize = buffer.length;
    mediaFileName = `${msgId}.${extFrom(filename, mimeType)}`;
    await fs.promises.mkdir(UPLOADS_DIR, { recursive: true });
    await fs.promises.writeFile(path.join(UPLOADS_DIR, mediaFileName), buffer);
  }

  const storedText = text || (isMedia ? mediaPlaceholder(requestedType) : '');
  const msg = {
    id: msgId,
    conversation_id: conv.id,
    sender: 'agent',
    sender_name: req.user.name,
    text: storedText,
    wa_type: isMedia ? requestedType : 'text',
    media_url: mediaFileName || remoteUrl || null,
    mime_type: mimeType,
    filename,
    media_size: mediaSize,
  };

  await query(
    `INSERT INTO messages (id, conversation_id, sender, sender_name, text, timestamp, wa_type, media_url, mime_type, filename, media_size)
     VALUES (:id, :conversation_id, :sender, :sender_name, :text, NOW(), :wa_type, :media_url, :mime_type, :filename, :media_size)`,
    msg
  );

  const preview = text || storedText;
  const nextStatus = conv.status === 'closed' ? 'open' : conv.status;
  await query(
    `UPDATE conversations SET last_message = :text, last_message_at = NOW(), status = :status WHERE id = :id`,
    { text: preview, status: nextStatus, id: conv.id }
  );

  // Envio via Orkesio da conexão vinculada à conversa (best effort).
  // POST /messages {to,type,text|base64|url,track_source,track_id,options:{async:false}}
  let whatsappSend = { ok: false, skipped: true, error: 'Nenhuma conexão WhatsApp configurada para esta conversa.' };
  try {
    const conn = await resolveConnectionForConversation(conv);
    const to = conv.external_chat_id || (conv.contact_phone || '').replace(/\D/g, '');
    if (conn && conn.enabled && conn.autoSend && to) {
      const data = await orkesio.sendMessage(conn, {
        to,
        type: msg.wa_type,
        text: text || undefined,
        base64: base64Raw || undefined,
        url: remoteUrl || undefined,
        mime_type: mimeType || undefined,
        filename: filename || undefined,
        track_source: 'chatzap_crm',
        track_id: msg.id,
      });
      whatsappSend = { ok: true, id: data?.id || null, status: data?.status || null, connectionId: conn.id };
      if (data?.id) {
        await query(
          'UPDATE messages SET external_message_id = :ext, external_status = :st WHERE id = :id',
          { ext: data.id, st: data.status || null, id: msg.id }
        );
      }
      if (!conv.whatsapp_connection_id) {
        await query('UPDATE conversations SET whatsapp_connection_id = :cid WHERE id = :id', { cid: conn.id, id: conv.id });
      }
    }
  } catch (err) {
    console.error('[orkesio] send error:', err.message);
    whatsappSend = { ok: false, error: err.message, code: err.code || null };
  }

  const rows = await query('SELECT * FROM messages WHERE id = :id LIMIT 1', { id: msg.id });
  res.status(201).json({ ...mapMessage(rows[0]), whatsappSend });
});

// Editar mensagem (PATCH /messages na Orkesio p/ mensagens nossas com id externo;
// sem id externo/conexão, edita só no CRM). WhatsApp aceita até 15 min após o envio.
router.patch('/:id/messages/:messageId', authRequired, async (req, res) => {
  const convRows = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (convRows.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const conv = convRows[0];
  const message = await findMessage(conv.id, req.params.messageId);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  if (message.deleted) return res.status(400).json({ error: 'Mensagem apagada não pode ser editada.' });

  const text = req.body?.text ? String(req.body.text).trim() : '';
  if (!text) return res.status(400).json({ error: 'Texto não pode ser vazio.' });

  let whatsappEdit = { ok: false, skipped: true };
  const conn = await resolveConnectionForConversation(conv);
  if (message.external_message_id && conn && conn.enabled) {
    try {
      const data = await orkesio.editMessage(conn, { message_id: message.external_message_id, text });
      whatsappEdit = { ok: true, id: data?.id || null };
    } catch (err) {
      return res.status(err.status || 502).json({ error: `WhatsApp não aceitou a edição: ${err.message}`, code: err.code || null, upstreamStatus: err.upstreamStatus || null });
    }
  }

  await query('UPDATE messages SET text = :text, edited_at = NOW() WHERE id = :id', { text, id: message.id });
  const rows = await query('SELECT * FROM messages WHERE id = :id LIMIT 1', { id: message.id });
  res.json({ ...mapMessage(rows[0]), whatsappEdit });
});

// Excluir mensagem (DELETE /messages/{id} na Orkesio quando houver id externo).
// Localmente: soft-delete (some da conversa, arquivo local removido).
router.delete('/:id/messages/:messageId', authRequired, async (req, res) => {
  const convRows = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (convRows.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const conv = convRows[0];
  const message = await findMessage(conv.id, req.params.messageId);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  if (message.deleted) return res.status(400).json({ error: 'Mensagem já apagada.' });

  let whatsappDelete = { ok: false, skipped: true };
  const conn = await resolveConnectionForConversation(conv);
  if (message.external_message_id && conn && conn.enabled) {
    try {
      await orkesio.deleteMessage(conn, message.external_message_id);
      whatsappDelete = { ok: true };
    } catch (err) {
      whatsappDelete = { ok: false, error: err.message, code: err.code || null };
    }
  }

  deleteLocalFile(message);
  await query(
    `UPDATE messages SET deleted = 1, pinned = 0, pinned_until = NULL, text = :text, media_url = NULL WHERE id = :id`,
    { text: 'Mensagem apagada', id: message.id }
  );
  const rows = await query('SELECT * FROM messages WHERE id = :id LIMIT 1', { id: message.id });
  res.json({ ...mapMessage(rows[0]), whatsappDelete });
});

// Fixar/desafixar (POST /messages/pin na Orkesio quando houver id externo).
// No CRM só uma mensagem fica fixada por conversa.
router.post('/:id/messages/:messageId/pin', authRequired, async (req, res) => {
  const convRows = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (convRows.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const conv = convRows[0];
  const message = await findMessage(conv.id, req.params.messageId);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  if (message.deleted) return res.status(400).json({ error: 'Mensagem apagada não pode ser fixada.' });

  const durationDays = [1, 7, 30].includes(Number(req.body?.durationDays)) ? Number(req.body.durationDays) : 7;
  const pinned = req.body?.pinned !== undefined ? !!req.body.pinned : !message.pinned;

  let whatsappPin = { ok: false, skipped: true };
  const conn = await resolveConnectionForConversation(conv);
  let pinnedUntil = null;
  if (message.external_message_id && conn && conn.enabled) {
    try {
      const data = await orkesio.pinMessage(conn, {
        message_id: message.external_message_id,
        pin: pinned,
        duration_days: pinned ? durationDays : undefined,
      });
      whatsappPin = { ok: true };
      pinnedUntil = data?.pinned_until || null;
    } catch (err) {
      whatsappPin = { ok: false, error: err.message, code: err.code || null };
    }
  }
  if (pinned && !pinnedUntil) {
    pinnedUntil = new Date(Date.now() + durationDays * 24 * 3600 * 1000);
  }

  if (pinned) {
    await query('UPDATE messages SET pinned = 0, pinned_until = NULL WHERE conversation_id = :cid AND pinned = 1', { cid: conv.id });
  }
  await query('UPDATE messages SET pinned = :pinned, pinned_until = :until WHERE id = :id', {
    pinned: pinned ? 1 : 0,
    until: pinned ? pinnedUntil : null,
    id: message.id,
  });
  const rows = await query('SELECT * FROM messages WHERE id = :id LIMIT 1', { id: message.id });
  res.json({ ...mapMessage(rows[0]), whatsappPin });
});

// URL temporária (48h) da mídia recebida, via POST /messages/media da Orkesio.
router.get('/:id/messages/:messageId/media-url', authRequired, async (req, res) => {
  const convRows = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (convRows.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const conv = convRows[0];
  const message = await findMessage(conv.id, req.params.messageId);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  if (!MEDIA_TYPES.includes(message.wa_type) && message.wa_type !== 'video_note') {
    return res.status(400).json({ error: 'Esta mensagem não tem mídia.' });
  }
  if (/^https?:\/\//i.test(message.media_url || '') && !message.external_message_id) {
    return res.json({ url: message.media_url, local: false });
  }
  if (!message.external_message_id) {
    return res.json({ url: `/conversations/media/${message.id}`, local: true });
  }
  const conn = await resolveConnectionForConversation(conv);
  if (!conn) return res.status(400).json({ error: 'Nenhuma conexão WhatsApp configurada.' });
  try {
    // força renovar o link (48h): limpa a URL guardada antes de pedir outra
    await query('UPDATE messages SET media_url = NULL WHERE id = :id', { id: message.id });
    const url = await ensureMediaUrl(conn, { ...message, wa_type: message.wa_type });
    if (!url) return res.status(502).json({ error: 'Orkesio não retornou a mídia (pode ter expirado no WhatsApp).' });
    res.json({ url, local: false });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message, code: err.code || null, upstreamStatus: err.upstreamStatus || null });
  }
});

// Importa o histórico desta conversa do Orkesio (GET /messages?chat_id=...).
// Útil logo após o pareamento (history_days) e para recuperar mensagens perdidas.
router.post('/:id/sync-messages', authRequired, async (req, res) => {
  const convRows = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (convRows.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const conv = convRows[0];
  if (!conv.external_chat_id) {
    return res.status(400).json({ error: 'Conversa ainda não vinculada ao WhatsApp (sem chat externo).' });
  }
  const conn = await resolveConnectionForConversation(conv);
  if (!conn) return res.status(400).json({ error: 'Nenhuma conexão WhatsApp configurada.' });

  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const data = await orkesio.listMessages(conn, { chat_id: conv.external_chat_id, limit });
    const remote = (data?.messages || []).slice().reverse(); // API vem da mais nova p/ mais antiga
    let inserted = 0;
    const mediaToResolve = [];
    for (const msg of remote) {
      const chat = { id: conv.external_chat_id, name: conv.contact_name, lead: { phone: conv.contact_phone } };
      const result = await ingestOrkesioMessage({ connection: conn, msg, chat, forceConversationId: conv.id });
      if (result?.inserted) inserted += 1;
      if (result?.isMedia && result.messageId && inserted >= 0) mediaToResolve.push(result);
    }
    // Busca links de mídia (48h) das mais recentes sem URL — limitado p/ não travar a tela.
    let mediaResolved = 0;
    for (const item of mediaToResolve.slice(-10)) {
      try {
        const rows = await query('SELECT * FROM messages WHERE id = :id LIMIT 1', { id: item.messageId });
        if (rows[0] && rows[0].external_message_id && !/^https?:\/\//i.test(rows[0].media_url || '')) {
          const url = await ensureMediaUrl(conn, rows[0]);
          if (url) mediaResolved += 1;
        }
      } catch { /* mídia expirada/indisponível: segue com placeholder */ }
    }
    res.json({ ok: true, total: remote.length, inserted, mediaResolved });
  } catch (err) {
    res.status(err.status || 400).json({ ok: false, error: err.message, code: err.code || null });
  }
});

module.exports = router;
