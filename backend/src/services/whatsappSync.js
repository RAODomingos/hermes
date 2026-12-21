// Sincronização Orkesio -> banco local (conversas/mensagens), escopada por conexão.
// Chave natural: (whatsapp_connection_id, external_chat_id) para conversas e
// (conversation_id, external_message_id) para mensagens — a mesma mensagem pode
// existir em duas inboxes (ex.: grupo), então nunca deduplicar só pelo id externo.
//
// Política de conversa (services/attendanceSettings):
//  - continuous: reutiliza a última conversa do contato (reabre se fechada)
//  - unique:     conversa fechada nunca reabre; próxima mensagem abre nova
//  - reopen_2h:  dentro da janela (padrão 2h) reutiliza; fora, fecha a antiga
//                e abre uma nova

const crypto = require('crypto');
const { query } = require('../db');
const { resolveSessionPolicy } = require('./attendanceSettings');
const orkesio = require('./orkesio');

function digits(v) {
  return String(v || '').replace(/\D/g, '');
}

function toDbDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Conexão pode vir normalizada (camelCase, das rotas) ou crua do banco (snake_case).
function connDeptId(connection) {
  return connection?.department_id ?? connection?.departmentId ?? null;
}
function connProfileName(connection) {
  return connection?.profileName || connection?.profile_name || connection?.name || null;
}
function normalizeConn(connection) {
  if (!connection) return null;
  return {
    id: connection.id,
    name: connection.name,
    serverUrl: connection.serverUrl || connection.server_url,
    inboxId: connection.inboxId || connection.inbox_id,
    inboxToken: connection.inboxToken || connection.inbox_token,
    departmentId: connDeptId(connection),
    department_id: connDeptId(connection),
    webhookSecret: connection.webhookSecret || connection.webhook_secret || null,
    webhook_secret: connection.webhook_secret || connection.webhookSecret || null,
    status: connection.status || null,
    phone: connection.phone || null,
    profileName: connProfileName(connection),
    profile_name: connection.profile_name || connection.profileName || null,
    session_mode: connection.session_mode ?? connection.sessionMode ?? null,
    sessionMode: connection.sessionMode ?? connection.session_mode ?? null,
    reopen_after_hours: connection.reopen_after_hours ?? connection.reopenAfterHours ?? null,
    reopenAfterHours: connection.reopenAfterHours ?? connection.reopen_after_hours ?? null,
  };
}

const TYPE_PLACEHOLDER = {
  image: '[Foto]',
  video: '[Vídeo]',
  video_note: '[Vídeo]',
  audio: '[Áudio]',
  voice: '[Áudio]',
  document: '[Documento]',
  sticker: '[Figurinha]',
  location: '[Localização]',
  contacts: '[Contato]',
  poll: '[Enquete]',
  poll_vote: '[Voto em enquete]',
  buttons: '[Botões]',
  list: '[Lista]',
  carousel: '[Carrossel]',
  call: '[Ligação]',
  payment: '[Cobrança]',
  event: '[Evento]',
  album: '[Álbum]',
  reaction: null,
  system: null,
  group_participant: null,
};

const MEDIA_TYPES = ['image', 'video', 'video_note', 'audio', 'voice', 'document', 'sticker'];

function textForMessage(msg) {
  if (!msg) return null;
  if (msg.category && msg.category !== 'conversation' && msg.category !== 'unsent') return null;
  // Deletada no WhatsApp mas com conteúdo no payload: preserva o texto (CRM mantém o registro).
  if (msg.text && String(msg.text).trim()) return String(msg.text);
  if (msg.deleted) return '[Mensagem apagada]';
  const t = msg.type || '';
  if (t in TYPE_PLACEHOLDER) return TYPE_PLACEHOLDER[t];
  if (t === 'text') return null;
  return `[${t || 'Mensagem'}]`;
}

function chatPhone(chat, msg) {
  const leadPhone = chat?.lead?.phone;
  const authorPhone = msg?.author?.phone;
  const raw = leadPhone || authorPhone || chat?.id || '';
  const idPhone = String(raw).split('@')[0];
  const d = digits(idPhone);
  return d || null;
}

// Foto do contato no WhatsApp: vem em picture_url do chat (GET /chats, webhook) — nunca manual.
function chatPicture(chat, msg) {
  return (
    chat?.picture_url ||
    chat?.picture_preview_url ||
    chat?.picture?.url ||
    msg?.author?.picture_url ||
    msg?.chat?.picture_url ||
    null
  );
}

function chatName(chat, msg) {
  return (
    chat?.name ||
    chat?.contact_name ||
    chat?.push_name ||
    chat?.lead?.name ||
    chat?.lead?.full_name ||
    msg?.author?.name ||
    null
  );
}

// Última conversa local deste chat externo (escopo: conexão > qualquer conexão).
async function findLatestConversation(connectionId, externalChatId) {
  if (!externalChatId) return null;
  const order = 'ORDER BY COALESCE(last_message_at, created_at) DESC LIMIT 1';
  if (connectionId) {
    const rows = await query(
      `SELECT * FROM conversations WHERE whatsapp_connection_id = :cid AND external_chat_id = :ext ${order}`,
      { cid: connectionId, ext: externalChatId }
    );
    if (rows[0]) return rows[0];
  }
  const rows = await query(`SELECT * FROM conversations WHERE external_chat_id = :ext ${order}`, { ext: externalChatId });
  return rows[0] || null;
}

async function findConversation(connectionId, externalChatId) {
  return findLatestConversation(connectionId, externalChatId);
}

function isWithinWindow(conversation, hours, now = new Date()) {
  const last = toDbDate(conversation.last_message_at) || toDbDate(conversation.created_at);
  if (!last) return true;
  return now.getTime() - last.getTime() <= Math.max(0, Number(hours) || 0) * 3600 * 1000;
}

// Decide reutilizar a conversa existente ou abrir uma nova, conforme a política.
async function decideReuse(existing, connection, at) {
  if (!existing) return { reuse: false };
  const policy = await resolveSessionPolicy(connection, existing.department_id || connDeptId(connection));
  const now = at || new Date();
  if (policy.mode === 'continuous') return { reuse: true, policy };
  if (policy.mode === 'unique') return { reuse: existing.status !== 'closed', policy };
  // reopen_2h
  return { reuse: isWithinWindow(existing, policy.reopenAfterHours, now), policy };
}

async function upsertConversation({ connection: rawConnection, chat, msg, previewText, lastAt, forceConversationId, reuseLatestDirectly }) {
  const connection = normalizeConn(rawConnection);
  const externalChatId = chat?.id || msg?.chat_id || null;
  const phone = chatPhone(chat, msg);
  const name = chatName(chat, msg);
  const picture = chatPicture(chat, msg);

  let existing = null;
  if (forceConversationId) {
    const rows = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: forceConversationId });
    existing = rows[0] || null;
  } else if (externalChatId) {
    existing = await findLatestConversation(connection?.id, externalChatId);
  }

  let reuse = false;
  if (existing) {
    if (forceConversationId || reuseLatestDirectly) reuse = true;
    else ({ reuse } = await decideReuse(existing, connection, lastAt || toDbDate(msg?.sent_at) || new Date()));
  }

  if (existing && reuse) {
    const patch = {};
    if (connection?.id && !existing.whatsapp_connection_id) patch.whatsapp_connection_id = connection.id;
    if (externalChatId && !existing.external_chat_id) patch.external_chat_id = externalChatId;
    if (name && (!existing.contact_name || existing.contact_name === existing.contact_phone)) patch.contact_name = name;
    if (picture && existing.contact_avatar_url !== picture) patch.contact_avatar_url = picture;
    if (phone && (!existing.contact_phone || existing.contact_phone === externalChatId)) {
      patch.contact_phone = phone.startsWith('+') ? phone : `+${phone}`;
    }
    if (previewText !== undefined && previewText !== null) patch.last_message = previewText;
    if (lastAt) patch.last_message_at = lastAt;
    if (connDeptId(connection) && !existing.department_id) patch.department_id = connDeptId(connection);
    if (Object.keys(patch).length) {
      const sets = Object.keys(patch).map((k) => `${k} = :${k}`).join(', ');
      await query(`UPDATE conversations SET ${sets} WHERE id = :id`, { ...patch, id: existing.id });
      const updated = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id: existing.id });
      return updated[0];
    }
    return existing;
  }

  // Abrindo conversa nova: fecha a anterior quando a política mandou não reutilizar.
  if (existing && !reuse && existing.status !== 'closed' && !forceConversationId) {
    await query('UPDATE conversations SET status = :status WHERE id = :id', { status: 'closed', id: existing.id });
  }

  const id = crypto.randomUUID();
  const contactName = name || (phone ? `+${phone}` : 'Contato WhatsApp');
  const contactPhone = phone ? (phone.startsWith('+') ? phone : `+${phone}`) : (externalChatId || 'WhatsApp');
  // Herda e-mail/foto/comentário interno de outra conversa do mesmo cliente (telefone)
  let inherited = {};
  const phoneDigits = digits(contactPhone);
  if (phoneDigits) {
    const profileRows = await query('SELECT contact_phone, contact_email, contact_avatar_url, customer_note FROM conversations ORDER BY created_at DESC').catch(() => []);
    const same = profileRows.filter((r) => digits(r.contact_phone) === phoneDigits);
    inherited = {
      contact_email: same.find((r) => r.contact_email)?.contact_email || null,
      contact_avatar_url: same.find((r) => r.contact_avatar_url)?.contact_avatar_url || null,
      customer_note: same.find((r) => r.customer_note)?.customer_note || null,
    };
  }
  await query(
    `INSERT INTO conversations (id, contact_name, contact_phone, department_id, assigned_to, status, last_message, last_message_at, unread, external_chat_id, whatsapp_connection_id, contact_email, contact_avatar_url, customer_note)
     VALUES (:id,:contact_name,:contact_phone,:department_id,NULL,'open',:last_message,:last_message_at,0,:external_chat_id,:whatsapp_connection_id,:contact_email,:contact_avatar_url,:customer_note)`,
    {
      id,
      contact_name: contactName,
      contact_phone: contactPhone,
      department_id: connDeptId(connection),
      last_message: previewText || '',
      last_message_at: lastAt || new Date(),
      external_chat_id: externalChatId,
      whatsapp_connection_id: connection?.id || null,
      ...inherited,
      contact_avatar_url: picture || inherited.contact_avatar_url || null,
    }
  );
  const created = await query('SELECT * FROM conversations WHERE id = :id LIMIT 1', { id });
  return created[0];
}

// Resposta/citação vinda do WhatsApp: msg.reply_to (id externo) + msg.quoted {id, author, preview}.
async function resolveReplyFields(conversation, msg) {
  const empty = { reply_to_id: null, reply_to_text: null, reply_to_sender_name: null };
  const quoted = msg?.quoted && typeof msg.quoted === 'object' ? msg.quoted : null;
  const replyExtId = msg?.reply_to ? String(msg.reply_to) : (quoted?.id ? String(quoted.id) : null);
  if (!replyExtId && !quoted) return empty;
  let localId = replyExtId;
  let senderName = quoted?.author?.name || '';
  let text = quoted?.preview || '';
  if (replyExtId) {
    const rows = await query(
      'SELECT id, sender_name, text, deleted FROM messages WHERE conversation_id = :cid AND external_message_id = :ext LIMIT 1',
      { cid: conversation.id, ext: replyExtId }
    ).catch(() => []);
    if (rows[0]) {
      localId = rows[0].id;
      senderName = senderName || rows[0].sender_name || '';
      text = text || rows[0].text || '';
    }
  }
  return {
    reply_to_id: localId,
    reply_to_text: String(text || '').slice(0, 500) || null,
    reply_to_sender_name: senderName || null,
  };
}

async function upsertMessage({ conversation, msg, sender, senderName, text, timestamp, externalStatus }) {
  const externalId = msg?.id ? String(msg.id) : null;
  const waType = msg?.type || 'text';
  const mediaUrl = msg?.url || null;
  const mimeType = msg?.mime_type || null;
  const filename = msg?.filename || null;
  const mediaSize = msg?.size ? Number(msg.size) : null;
  const isDeleted = msg?.deleted ? 1 : 0;

  if (externalId) {
    const exists = await query(
      'SELECT id FROM messages WHERE conversation_id = :cid AND external_message_id = :ext LIMIT 1',
      { cid: conversation.id, ext: externalId }
    );
    if (exists.length) {
      const sets = [];
      const params = { id: exists[0].id };
      if (externalStatus || msg?.status) { sets.push('external_status = :st'); params.st = externalStatus || msg.status; }
      if (mediaUrl) { sets.push('media_url = :url'); params.url = mediaUrl; }
      if (mimeType) { sets.push('mime_type = :mime'); params.mime = mimeType; }
      if (filename) { sets.push('filename = :fn'); params.fn = filename; }
      if (msg?.reply_to || msg?.quoted) {
        const rf = await resolveReplyFields(conversation, msg);
        if (rf.reply_to_id) { sets.push('reply_to_id = :reply_to_id'); params.reply_to_id = rf.reply_to_id; }
        if (rf.reply_to_text) { sets.push('reply_to_text = :reply_to_text'); params.reply_to_text = rf.reply_to_text; }
        if (rf.reply_to_sender_name) { sets.push('reply_to_sender_name = :reply_to_sender_name'); params.reply_to_sender_name = rf.reply_to_sender_name; }
      }
      if (sets.length) await query(`UPDATE messages SET ${sets.join(', ')} WHERE id = :id`, params);
      return { inserted: false, id: exists[0].id };
    }
  }

  // Eco de envio nosso (message.sent): o track_id é o id local da mensagem.
  if (msg?.track_id) {
    const byTrack = await query(
      'SELECT id FROM messages WHERE conversation_id = :cid AND id = :tid LIMIT 1',
      { cid: conversation.id, tid: String(msg.track_id) }
    );
    if (byTrack.length) {
      await query('UPDATE messages SET external_message_id = :ext, external_status = :st WHERE id = :id', {
        ext: externalId,
        st: externalStatus || msg?.status || null,
        id: byTrack[0].id,
      });
      return { inserted: false, id: byTrack[0].id };
    }
  }

  const id = crypto.randomUUID();
  const replyFields = await resolveReplyFields(conversation, msg);
  const contactRaw = waType === 'contacts' ? msg?.contacts?.[0] : null;
  const contactPayload = contactRaw ? JSON.stringify({
    name: String(contactRaw.name || 'Contato'),
    phone: String(contactRaw.phones?.[0]?.number || contactRaw.phones?.[0] || '').replace(/\D/g, ''),
  }) : null;
  await query(
    `INSERT INTO messages (id, conversation_id, sender, sender_name, text, timestamp, external_message_id, external_status, wa_type, media_url, mime_type, filename, media_size, deleted, reply_to_id, reply_to_text, reply_to_sender_name, contact_payload)
     VALUES (:id,:conversation_id,:sender,:sender_name,:text,:timestamp,:external_message_id,:external_status,:wa_type,:media_url,:mime_type,:filename,:media_size,:deleted,:reply_to_id,:reply_to_text,:reply_to_sender_name,:contact_payload)`,
    {
      id,
      conversation_id: conversation.id,
      sender,
      sender_name: senderName || (sender === 'agent' ? 'Atendente' : conversation.contact_name || 'Contato'),
      text,
      timestamp: timestamp || new Date(),
      external_message_id: externalId,
      external_status: externalStatus || msg?.status || null,
      wa_type: waType,
      media_url: mediaUrl,
      mime_type: mimeType,
      filename,
      media_size: mediaSize,
      deleted: isDeleted,
      ...replyFields,
      contact_payload: contactPayload,
    }
  );
  return { inserted: true, id };
}

async function applyLastMessage(conversation, { text, at, incrementUnread }) {
  await query(
    `UPDATE conversations
     SET last_message = :text, last_message_at = :at,
         unread = unread + :inc,
         status = IF(status = 'closed', 'open', status)
     WHERE id = :id`,
    { text, at: at || new Date(), inc: incrementUnread ? 1 : 0, id: conversation.id }
  );
}

// Pede a mídia à Orkesio (POST /messages/media -> url válida por 48h) e guarda a URL.
async function ensureMediaUrl(connection, localMessage) {
  const conn = normalizeConn(connection);
  if (!conn || !localMessage?.external_message_id) return null;
  const waType = localMessage.wa_type || localMessage.waType;
  if (!MEDIA_TYPES.includes(waType)) return null;
  const data = await orkesio.downloadMedia(conn, { message_id: localMessage.external_message_id });
  if (data?.url) {
    await query('UPDATE messages SET media_url = :url, mime_type = COALESCE(:mime, mime_type) WHERE id = :id', {
      url: data.url,
      mime: data.mime_type || null,
      id: localMessage.id,
    });
    return data.url;
  }
  return null;
}

// Converte uma mensagem Orkesio (OrkesioMessage) em conversa+mensagem locais.
// Retorna { conversation, inserted, messageId, isMedia } ou null se o tipo não vira balão.
// opts.forceConversationId: força esta conversa (sync de histórico de uma conversa aberta).
async function ingestOrkesioMessage({ connection, msg, chat, forceConversationId }) {
  const text = textForMessage(msg);
  if (!text) return null;
  const conn = normalizeConn(connection);
  const direction = msg.direction === 'out' ? 'out' : 'in';
  const sender = direction === 'out' ? 'agent' : 'contact';
  const senderName =
    direction === 'out'
      ? msg.user?.name || connProfileName(conn) || 'Atendente'
      : msg.author?.name || chatName(chat, msg) || 'Contato';
  const at = toDbDate(msg.sent_at) || new Date();

  const conversation = await upsertConversation({
    connection: conn,
    chat,
    msg,
    previewText: text,
    lastAt: at,
    forceConversationId,
  });
  const { inserted, id } = await upsertMessage({
    conversation,
    msg,
    sender,
    senderName,
    text,
    timestamp: at,
    externalStatus: msg.status || null,
  });
  if (inserted) {
    await applyLastMessage(conversation, { text, at, incrementUnread: direction === 'in' });
  }
  return { conversation, inserted, messageId: id, isMedia: MEDIA_TYPES.includes(msg.type || '') };
}

module.exports = {
  digits,
  toDbDate,
  textForMessage,
  findConversation,
  findLatestConversation,
  upsertConversation,
  upsertMessage,
  ingestOrkesioMessage,
  ensureMediaUrl,
  normalizeConn,
  MEDIA_TYPES,
};
