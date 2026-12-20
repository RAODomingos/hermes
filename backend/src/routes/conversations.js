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

function parseTags(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
  } catch { /* legado: texto separado por vírgula */ }
  return String(value).split(',').map((s) => s.trim()).filter(Boolean);
}

function phoneDigitsOnly(phone) {
  return String(phone || '').replace(/\D/g, '');
}

// Cliente = mesmo telefone (dígitos). Perfil (e-mail/foto/nota/tags) é compartilhado entre conversas dele.
async function latestCustomerProfile(phone) {
  const empty = { contactEmail: null, contactAvatarUrl: null, customerNote: '', tags: null };
  const digits = phoneDigitsOnly(phone);
  if (!digits) return empty;
  const rows = await query(
    'SELECT contact_phone, contact_email, contact_avatar_url, customer_note, tags FROM conversations ORDER BY created_at DESC'
  ).catch(() => []);
  const same = rows.filter((r) => phoneDigitsOnly(r.contact_phone) === digits);
  const tagsRow = same.find((r) => {
    const t = parseTags(r.tags);
    return t.length > 0;
  });
  return {
    contactEmail: same.find((r) => r.contact_email)?.contact_email || null,
    contactAvatarUrl: same.find((r) => r.contact_avatar_url)?.contact_avatar_url || null,
    customerNote: same.find((r) => r.customer_note)?.customer_note || '',
    tags: tagsRow ? tagsRow.tags : null,
  };
}

async function samePhoneConversationIds(phone) {
  const digits = phoneDigitsOnly(phone);
  if (!digits) return [];
  const rows = await query('SELECT id, contact_phone FROM conversations').catch(() => []);
  return rows.filter((r) => phoneDigitsOnly(r.contact_phone) === digits).map((r) => r.id);
}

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
    reaction: m.reaction || null,
    contact: (() => { try { return m.contact_payload ? JSON.parse(m.contact_payload) : null; } catch { return null; } })(),
    replyTo: m.reply_to_id
      ? { id: m.reply_to_id, text: m.reply_to_text || '', senderName: m.reply_to_sender_name || '' }
      : null,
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
    contactEmail: row.contact_email || null,
    contactAvatarUrl: row.contact_avatar_url || null,
    customerNote: row.customer_note || '',
    tags: parseTags(row.tags),
    departmentId: row.department_id,
    assignedTo: row.assigned_to,
    status: row.status,
    lastMessage: row.last_message || '',
    lastMessageAt: row.last_message_at,
    lastMessageSender: row.last_message_sender || null,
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
         w.name AS whatsapp_connection_name,
         (SELECT m.sender FROM messages m WHERE m.conversation_id = c.id ORDER BY m.timestamp DESC LIMIT 1) AS last_message_sender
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

// Últimas conversas do mesmo cliente (mesmo telefone), mais recente primeiro
router.get('/:id/customer-history', authRequired, async (req, res) => {
  const current = await query('SELECT id, contact_phone FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (current.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const digits = phoneDigitsOnly(current[0].contact_phone);
  const rows = await query(`${baseSelect} ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`);
  const list = rows.filter((r) => r.id === req.params.id || (digits && phoneDigitsOnly(r.contact_phone) === digits));
  res.json(list.slice(0, 10).map(mapConversation));
});

// Busca/ atualiza a foto do contato no WhatsApp (GET /chats/{id}/picture) e propaga ao cliente.
router.post('/:id/refresh-avatar', authRequired, async (req, res) => {
  const rows = await query(`${baseSelect} WHERE c.id = :id LIMIT 1`, { id: req.params.id });
  if (rows.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const conv = rows[0];
  const respond = async () => {
    const fresh = await query(`${baseSelect} WHERE c.id = :id LIMIT 1`, { id: req.params.id });
    return res.json(mapConversation(fresh[0]));
  };
  if (!conv.external_chat_id || !conv.whatsapp_connection_id) return respond();
  const conn = await resolveConnectionForConversation(conv);
  if (!conn || !conn.enabled) return respond();
  let url = null;
  try {
    const data = await orkesio.getChatPicture(conn, { chat_id: conv.external_chat_id, size: 'preview', force: req.body?.force === true });
    url = data?.url || null;
  } catch (err) {
    return res.status(err.status || 502).json({ error: `Não foi possível buscar a foto do WhatsApp: ${err.message}`, code: err.code || null, upstreamStatus: err.upstreamStatus || null });
  }
  if (url !== (conv.contact_avatar_url || null)) {
    const ids = await samePhoneConversationIds(conv.contact_phone);
    await query('UPDATE conversations SET contact_avatar_url = :url WHERE id = :id', { url, id: conv.id });
    for (const otherId of ids) {
      if (otherId !== conv.id) await query('UPDATE conversations SET contact_avatar_url = :url WHERE id = :id', { url, id: otherId });
    }
  }
  return respond();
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
  const inherited = await latestCustomerProfile(contactPhone);
  await query(
    `INSERT INTO conversations (id, contact_name, contact_phone, department_id, assigned_to, status, last_message, last_message_at, unread, whatsapp_connection_id, contact_email, contact_avatar_url, customer_note, tags)
     VALUES (:id, :contact_name, :contact_phone, :department_id, NULL, 'open', '', NOW(), 0, :whatsapp_connection_id, :contact_email, :contact_avatar_url, :customer_note, :tags)`,
    {
      id,
      contact_name: String(contactName).trim(),
      contact_phone: String(contactPhone).trim(),
      department_id: finalDepartmentId,
      whatsapp_connection_id: whatsappConnectionId || null,
      contact_email: inherited.contactEmail,
      contact_avatar_url: inherited.contactAvatarUrl,
      customer_note: inherited.customerNote || null,
      tags: inherited.tags || null,
    }
  );
  const rows = await query(`${baseSelect} WHERE c.id = :id LIMIT 1`, { id });
  res.status(201).json(mapConversation(rows[0]));
});

router.patch('/:id', authRequired, async (req, res) => {
  const existing = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (existing.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });

  const { status, departmentId, assignedTo, unread, whatsappConnectionId, contactName, contactPhone, contactEmail, customerNote, tags } = req.body || {};
  const fields = [];
  const params = { id: req.params.id };
  // Campos do cliente (e-mail/foto/nota): propagam para todas as conversas do mesmo telefone
  const customerFields = [];
  const customerParams = {};

  if (status !== undefined) { fields.push('status = :status'); params.status = status; }
  if (departmentId !== undefined) { fields.push('department_id = :department_id'); params.department_id = departmentId || null; }
  if (assignedTo !== undefined) { fields.push('assigned_to = :assigned_to'); params.assigned_to = assignedTo || null; }
  if (unread !== undefined) { fields.push('unread = :unread'); params.unread = Number(unread); }
  if (whatsappConnectionId !== undefined) { fields.push('whatsapp_connection_id = :whatsapp_connection_id'); params.whatsapp_connection_id = whatsappConnectionId || null; }

  if (contactEmail !== undefined) {
    const email = String(contactEmail || '').trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: 'E-mail inválido.' });
    fields.push('contact_email = :contact_email'); params.contact_email = email || null;
    customerFields.push('contact_email = :c_contact_email'); customerParams.c_contact_email = email || null;
  }
  // Foto NÃO é editável manualmente: vem do WhatsApp (sync/webhook ou POST /:id/refresh-avatar).
  if (contactName !== undefined) {
    const name = String(contactName || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    if (!name) return res.status(400).json({ error: 'Nome do cliente não pode ficar vazio.' });
    fields.push('contact_name = :contact_name'); params.contact_name = name;
    customerFields.push('contact_name = :c_contact_name'); customerParams.c_contact_name = name;
  }
  if (contactPhone !== undefined) {
    const phone = String(contactPhone || '').trim();
    const digits = phoneDigitsOnly(phone);
    if (digits.length < 10 || digits.length > 15) return res.status(400).json({ error: 'Telefone inválido (use DDD + número).' });
    fields.push('contact_phone = :contact_phone'); params.contact_phone = phone;
    customerFields.push('contact_phone = :c_contact_phone'); customerParams.c_contact_phone = phone;
  }
  if (customerNote !== undefined) {
    const note = String(customerNote || '').trim().slice(0, 2000);
    fields.push('customer_note = :customer_note'); params.customer_note = note || null;
    customerFields.push('customer_note = :c_customer_note'); customerParams.c_customer_note = note || null;
  }
  if (tags !== undefined) {
    if (!Array.isArray(tags)) return res.status(400).json({ error: 'Tags devem ser uma lista.' });
    const seen = new Set();
    const normalized = [];
    for (const raw of tags) {
      const tag = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 40);
      if (!tag || seen.has(tag.toLowerCase())) continue;
      seen.add(tag.toLowerCase());
      normalized.push(tag);
      if (normalized.length >= 20) break;
    }
    const tagsJson = JSON.stringify(normalized);
    fields.push('tags = :tags'); params.tags = tagsJson;
    // Tags são do cliente (contato), não da conversa: propaga para todas as conversas do mesmo telefone.
    customerFields.push('tags = :c_tags'); customerParams.c_tags = tagsJson;
  }

  if (fields.length > 0) {
    await query(`UPDATE conversations SET ${fields.join(', ')} WHERE id = :id`, params);
  }

  if (customerFields.length > 0) {
    const ids = await samePhoneConversationIds(existing[0].contact_phone);
    for (const otherId of ids) {
      if (otherId === req.params.id) continue;
      await query(`UPDATE conversations SET ${customerFields.join(', ')} WHERE id = :otherId`, { ...customerParams, otherId });
    }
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
  const isContact = requestedType === 'contacts';
  const isMedia = MEDIA_SEND_TYPES.includes(requestedType);
  const base64Raw = body.base64 ? String(body.base64).replace(/^data:[^;,]+;base64,/, '') : null;
  const remoteUrl = body.url ? String(body.url).trim() : null;

  // Contato compartilhado: {name, phone} (ou contacts[0] no formato da Orkesio)
  let contactPayload = null;
  if (isContact) {
    const raw = Array.isArray(body.contacts) ? body.contacts[0] : (body.contact || null);
    const phones = raw?.phones;
    const phoneRaw = String(raw?.phone || (Array.isArray(phones) ? (typeof phones[0] === 'string' ? phones[0] : phones[0]?.number) : '') || '').trim();
    const digits = phoneRaw.replace(/\D/g, '');
    const name = String(raw?.name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    if (!name || digits.length < 10 || digits.length > 15) {
      return res.status(400).json({ error: 'Contato inválido: informe nome e telefone com DDD.' });
    }
    contactPayload = { name, phone: digits.startsWith('55') ? digits : (digits.length <= 11 ? '55' + digits : digits) };
  }

  if (!isMedia && !isContact && !text) {
    return res.status(400).json({ error: 'Mensagem não pode ser vazia.' });
  }
  if (requestedType !== 'text' && !isMedia && !isContact) {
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

  // Responder/citar: valida a mensagem original na mesma conversa e guarda snapshot p/ exibição
  let replySnapshot = null;
  if (body.replyToId) {
    const target = await findMessage(conv.id, String(body.replyToId));
    if (!target) return res.status(400).json({ error: 'Mensagem respondida não encontrada.' });
    replySnapshot = {
      id: target.id,
      text: target.deleted ? 'Mensagem apagada' : String(target.text || '').slice(0, 500),
      senderName: target.sender_name || '',
      // Apagada: a API não aceita reply_to nela — a citação fica só no CRM
      externalId: target.deleted ? null : (target.external_message_id || null),
    };
  }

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

  const storedText = text || (isContact ? '[Contato]' : (isMedia ? mediaPlaceholder(requestedType) : ''));
  const msg = {
    id: msgId,
    conversation_id: conv.id,
    sender: 'agent',
    sender_name: req.user.name,
    text: storedText,
    wa_type: isContact ? 'contacts' : (isMedia ? requestedType : 'text'),
    media_url: mediaFileName || remoteUrl || null,
    mime_type: mimeType,
    filename,
    media_size: mediaSize,
    reply_to_id: replySnapshot?.id || null,
    reply_to_text: replySnapshot?.text || null,
    reply_to_sender_name: replySnapshot?.senderName || null,
    contact_payload: contactPayload ? JSON.stringify(contactPayload) : null,
  };

  await query(
    `INSERT INTO messages (id, conversation_id, sender, sender_name, text, timestamp, wa_type, media_url, mime_type, filename, media_size, reply_to_id, reply_to_text, reply_to_sender_name, contact_payload)
     VALUES (:id, :conversation_id, :sender, :sender_name, :text, NOW(), :wa_type, :media_url, :mime_type, :filename, :media_size, :reply_to_id, :reply_to_text, :reply_to_sender_name, :contact_payload)`,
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
        text: isContact ? undefined : (text || undefined),
        base64: base64Raw || undefined,
        url: remoteUrl || undefined,
        mime_type: mimeType || undefined,
        filename: filename || undefined,
        contacts: isContact ? [{ name: contactPayload.name, phones: [{ number: contactPayload.phone }] }] : undefined,
        reply_to: replySnapshot?.externalId || undefined,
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
  if (message.sender !== 'agent') return res.status(403).json({ error: 'Mensagem recebida do cliente não pode ser editada.' });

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

// Reagir com emoji (uma reação por mensagem; repetir o mesmo emoji remove, outro troca)
const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
router.patch('/:id/messages/:messageId/reaction', authRequired, async (req, res) => {
  const convRows = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: req.params.id });
  if (convRows.length === 0) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const message = await findMessage(convRows[0].id, req.params.messageId);
  if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
  if (message.deleted) return res.status(400).json({ error: 'Mensagem apagada não pode ser reagida.' });
  const emoji = String(req.body?.emoji || '').trim();
  if (emoji && !REACTION_EMOJIS.includes(emoji)) return res.status(400).json({ error: 'Emoji não suportado.' });
  const next = !emoji || emoji === message.reaction ? null : emoji;

  // Envia a reação ao WhatsApp via Orkesio (POST /messages/reactions; "" tira a reação da inbox).
  // Sem id externo/conexão, fica só no CRM.
  let whatsappReaction = { ok: false, skipped: true };
  const conn = await resolveConnectionForConversation(convRows[0]);
  if (message.external_message_id && conn && conn.enabled) {
    try {
      const data = await orkesio.reactMessage(conn, { message_id: message.external_message_id, emoji: next || '' });
      whatsappReaction = { ok: true, id: data?.id || null };
    } catch (err) {
      return res.status(err.status || 502).json({ error: `WhatsApp não aceitou a reação: ${err.message}`, code: err.code || null, upstreamStatus: err.upstreamStatus || null });
    }
  }

  await query('UPDATE messages SET reaction = :reaction WHERE id = :id', { reaction: next, id: message.id });
  const rows = await query('SELECT * FROM messages WHERE id = :id LIMIT 1', { id: message.id });
  res.json({ ...mapMessage(rows[0]), whatsappReaction });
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
  if (message.sender !== 'agent') return res.status(403).json({ error: 'Mensagem recebida do cliente não pode ser apagada.' });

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
