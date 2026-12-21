const express = require('express');
const crypto = require('crypto');
const { query } = require('../db');
const { findConnectionByInbox, cacheStatus } = require('./settings');
const { ingestOrkesioMessage, textForMessage, ensureMediaUrl, normalizeConn, findConversation } = require('../services/whatsappSync');
const { setPresence, clearPresence } = require('../services/presenceStore');
const { publish: publishRealtime } = require('../services/realtime');

const router = express.Router();

// Verificação Standard Webhooks (HMAC-SHA256), conforme
// https://orkesio.com/docs/guias/verificar-assinatura-webhook/
// Texto assinado: "<Webhook-Id>.<Webhook-Timestamp>.<corpo cru>"
// Chave: bytes do secret depois de "whsec_" decodificado de base64.
function verifyWebhookSignature(secret, headers, rawBody) {
  if (!secret) return false;
  const id = headers['webhook-id'];
  const ts = headers['webhook-timestamp'];
  if (!id || !ts) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const raw = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  const key = Buffer.from(String(secret).replace(/^whsec_/, ''), 'base64');
  const expected = Buffer.from(
    crypto.createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64')
  );
  return String(headers['webhook-signature'] || '')
    .split(' ')
    .some((s) => {
      if (!s.startsWith('v1,')) return false;
      const received = Buffer.from(s.replace(/^v1,/, ''));
      return received.length === expected.length && crypto.timingSafeEqual(received, expected);
    });
}

async function alreadyProcessed(eventId, connectionId, eventType) {
  if (!eventId) return false;
  let result = null;
  try {
    result = await query('INSERT IGNORE INTO webhook_events (event_id, connection_id, event_type) VALUES (:event_id,:connection_id,:event_type)', {
      event_id: String(eventId),
      connection_id: connectionId || null,
      event_type: eventType || null,
    });
  } catch {
    return false;
  }
  // INSERT IGNORE: affectedRows=1 => novo; 0 => já processado
  return Boolean(result && result.affectedRows === 0);
}

async function findLocalMessage(connection, externalMessageId, trackId) {
  let rows = [];
  if (externalMessageId && connection?.id) {
    rows = await query(
      `SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.whatsapp_connection_id = :cid AND m.external_message_id = :ext LIMIT 1`,
      { cid: connection.id, ext: String(externalMessageId) }
    );
  }
  if (!rows.length && externalMessageId) {
    rows = await query('SELECT * FROM messages WHERE external_message_id = :ext LIMIT 1', { ext: String(externalMessageId) });
  }
  if (!rows.length && trackId) {
    rows = await query('SELECT * FROM messages WHERE id = :id LIMIT 1', { id: String(trackId) });
  }
  return rows[0] || null;
}

async function updateMessageStatus(connection, externalMessageId, status, trackId, errorText) {
  if (!status) return null;
  const local = await findLocalMessage(connection, externalMessageId, trackId);
  if (!local) return null;
  if (status === 'failed') {
    await query('UPDATE messages SET external_status = :st, send_error = :err WHERE id = :id', {
      st: status,
      err: String(errorText || local.send_error || 'Falha no envio pelo WhatsApp').slice(0, 500),
      id: local.id,
    });
  } else {
    await query('UPDATE messages SET external_status = :st' + (status === 'sent' || status === 'delivered' || status === 'read' || status === 'played' ? ', send_error = NULL' : '') + ' WHERE id = :id', { st: status, id: local.id });
  }
  return local;
}

// Evento message.updated: change = edited | deleted | pinned | unpinned | media_ready
async function applyMessageUpdated(connection, msg, change) {
  const local = await findLocalMessage(connection, msg?.id, msg?.track_id);
  if (!local) return;
  if (change === 'edited' && msg.text) {
    await query('UPDATE messages SET text = :text, edited_at = NOW() WHERE id = :id', { text: String(msg.text), id: local.id });
  } else if (change === 'deleted' || msg.deleted) {
    // Preserva texto/mídia no CRM (auditoria): só marca como apagada — a tela exibe selo vermelho + conteúdo.
    await query('UPDATE messages SET deleted = 1, pinned = 0, pinned_until = NULL WHERE id = :id', { id: local.id });
  } else if (change === 'pinned' || (msg.pinned && change !== 'unpinned')) {
    await query('UPDATE messages SET pinned = 0, pinned_until = NULL WHERE conversation_id = :cid AND pinned = 1', { cid: local.conversation_id });
    await query('UPDATE messages SET pinned = 1, pinned_until = :until WHERE id = :id', { until: msg.pinned_until || null, id: local.id });
  } else if (change === 'unpinned') {
    await query('UPDATE messages SET pinned = 0, pinned_until = NULL WHERE id = :id', { id: local.id });
  } else if (change === 'media_ready' && msg.url) {
    await query('UPDATE messages SET media_url = :url, mime_type = COALESCE(:mime, mime_type) WHERE id = :id', { url: msg.url, mime: msg.mime_type || null, id: local.id });
  }
  return local;
}

// Rota com corpo cru (express.raw) para a assinatura conferir byte a byte.
// Montar antes do express.json() global (ver index.js).
router.post('/orkesio', express.raw({ type: 'application/json', limit: '5mb' }), async (req, res) => {
  const rawBody = req.body;
  let payload;
  try {
    payload = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '{}'));
  } catch {
    return res.status(400).json({ error: 'JSON inválido' });
  }

  const eventType = payload.type || '';
  const eventId = payload.id || req.headers['webhook-id'] || null;
  const inboxId = payload.inbox?.id ? String(payload.inbox.id) : null;
  const connectionIdParam = String(req.query.connectionId || '');

  // 1) Identifica a conexão: ?connectionId= -> envelope inbox.id -> única conexão
  let connection = null;
  if (inboxId) {
    connection = await findConnectionByInbox(null, inboxId);
  }
  if (!connection && connectionIdParam) {
    const rows = await query('SELECT * FROM whatsapp_connections WHERE id = :id LIMIT 1', { id: connectionIdParam });
    if (rows[0]) connection = normalizeConn(rows[0]);
  }
  if (!connection) {
    const rows = await query('SELECT * FROM whatsapp_connections ORDER BY created_at ASC LIMIT 1');
    connection = rows[0] ? normalizeConn(rows[0]) : null;
  }

  // 2) Assinatura (quando há secret guardado). Sem secret, aceita e avisa no log
  // (webhook cadastrado manualmente no painel: secret nem sempre chega até nós).
  const secrets = [connection?.webhook_secret || connection?.webhookSecret].filter(Boolean);
  const hasSignature = Boolean(req.headers['webhook-signature']);
  if (secrets.length && hasSignature) {
    const ok = secrets.some((s) => verifyWebhookSignature(s, req.headers, rawBody));
    if (!ok) return res.status(401).json({ error: 'Invalid webhook signature' });
  } else if (secrets.length && !hasSignature) {
    console.warn(`[webhook] entrega ${eventType} sem assinatura (secret configurado, header ausente)`);
  }

  // 3) Idempotência pelo id do evento (retentativas repetem o mesmo Webhook-Id)
  if (await alreadyProcessed(eventId, connection?.id, eventType)) {
    return res.json({ ok: true, duplicate: true });
  }

  try {
    const data = payload.data || {};

    if (eventType === 'inbox.status') {
      if (connection) {
        await cacheStatus(connection, {
          status: data.status || connection.status,
          reason: data.reason || null,
          phone: payload.inbox?.phone || connection.phone || null,
          name: payload.inbox?.name || null,
        });
      }
      return res.json({ ok: true });
    }

    if (eventType === 'message.status') {
      // Formato real: data.status + data.messages[] (docs: guia de envio).
      const items = Array.isArray(data.messages) ? data.messages : (data.message ? [data.message] : []);
      for (const item of items) {
        const local = await updateMessageStatus(connection, item.id, data.status || item.status, item.track_id, item.error?.message || data.error?.message);
        if (local?.conversation_id) publishRealtime('message.status', { conversationId: local.conversation_id, messageId: local.id });
      }
      return res.json({ ok: true });
    }

    if (eventType === 'message.failed') {
      const msg = data.message || {};
      const local = await updateMessageStatus(connection, msg.id, 'failed', msg.track_id, msg.error?.message || data.error?.message);
      if (local?.conversation_id) publishRealtime('message.status', { conversationId: local.conversation_id, messageId: local.id });
      return res.json({ ok: true });
    }

    if (eventType === 'chat.presence') {
      // Contato digitando/gravando: guarda em memória por ~20s (a tela consulta via polling da presença).
      const state = data.state || '';
      const chatId = data.chat?.id || null;
      if (chatId && (state === 'typing' || state === 'recording' || state === 'paused')) {
        const conv = await findConversation(connection?.id, String(chatId)).catch(() => null);
        if (conv) {
          if (state === 'paused') clearPresence(conv.id);
          else setPresence(conv.id, state, 20000);
          publishRealtime('presence', { conversationId: conv.id, state });
        }
      }
      return res.json({ ok: true });
    }

    if (eventType === 'message.updated') {
      const msg = data.message || data;
      const change = data.change || msg.change || null;
      const local = await applyMessageUpdated(connection, msg, change);
      if (local?.conversation_id) publishRealtime('message.updated', { conversationId: local.conversation_id, messageId: local.id });
      return res.json({ ok: true });
    }

    if (eventType === 'message.reaction') {
      // Reação da inbox feita fora do CRM (celular/WhatsApp Web): mantém a coluna local em dia.
      // Reação do cliente (in) não é exibida: o CRM guarda só a reação da inbox por mensagem.
      const msg = data.message || data.reaction || data || {};
      const targetId = msg.target?.id || msg.target_id || data.target?.id || null;
      const direction = msg.direction || data.direction || null;
      const emoji = String(msg.emoji || data.emoji || '').slice(0, 16);
      const action = msg.action || data.action || (emoji ? 'react' : 'unreact');
      if (targetId && direction === 'out') {
        const local = await findLocalMessage(connection, String(targetId), msg.track_id || null);
        if (local) {
          await query('UPDATE messages SET reaction = :reaction WHERE id = :id', {
            reaction: action === 'unreact' || !emoji ? null : emoji,
            id: local.id,
          });
          publishRealtime('message.reaction', { conversationId: local.conversation_id, messageId: local.id });
        }
      }
      return res.json({ ok: true });
    }

    if (eventType === 'message.received' || eventType === 'message.sent') {
      const msg = data.message || {};
      // history.* e outros não são balão; reaction/system também são filtrados em textForMessage
      const result = await ingestOrkesioMessage({ connection, msg, chat: data.chat || null });
      if (result?.conversation?.id) {
        clearPresence(result.conversation.id);
        publishRealtime('message.created', { conversationId: result.conversation.id, messageId: result.messageId, sender: msg.direction === 'out' ? 'agent' : 'contact' });
      }
      // Mídia recebida: busca o link (48h) em segundo plano p/ exibir no CRM.
      if (result?.isMedia && result.inserted && !msg.url) {
        void (async () => {
          try {
            const rows = await query('SELECT * FROM messages WHERE id = :id LIMIT 1', { id: result.messageId });
            if (rows[0]) await ensureMediaUrl(connection, rows[0]);
          } catch (e) {
            console.warn('[webhook] mídia:', e.message);
          }
        })();
      }
      return res.json({ ok: true, inserted: result ? result.inserted : false, ignored: !result });
    }

    // history.batch/completed, chat.*, demais: apenas ack (histórico via sync-chats / sync-messages)
    return res.json({ ok: true, ignored: true });
  } catch (err) {
    console.error('[webhook] erro ao processar evento:', err.message);
    return res.status(500).json({ error: 'Erro ao processar evento' });
  }
});

module.exports = router;
module.exports.verifyWebhookSignature = verifyWebhookSignature;
module.exports.textForMessage = textForMessage;
