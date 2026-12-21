// Escalonamento do nível vermelho: quando uma conversa aguardando resposta atinge
// redAfterMinutes (config geral de alertas), publica 'alert.escalation' via SSE para
// as telas conectadas (toast + notificação). Uma vez por episódio (por última mensagem
// do cliente), registrado no banco (alert_escalated_for) para não repetir nem ao reiniciar.

const { query } = require('../db');
const { getAlertSettings } = require('./alertSettings');
const { publish } = require('./realtime');

let timer = null;
let scanning = false;

async function scanOnce() {
  if (scanning) return;
  scanning = true;
  try {
    const settings = await getAlertSettings();
    if (settings.escalationEnabled === false) return;
    const red = settings.redAfterMinutes;
    const cutoff = new Date(Date.now() - red * 60000).toISOString().slice(0, 19).replace('T', ' ');
    const rows = await query(
      `SELECT c.id, c.contact_name, c.department_id, c.assigned_to, c.unread,
              c.last_message_at, c.created_at, c.alert_escalated_for, c.alert_escalated_at,
              d.name AS department_name, u.name AS assignee_name,
              (SELECT m.sender FROM messages m WHERE m.conversation_id = c.id ORDER BY m.timestamp DESC LIMIT 1) AS last_message_sender
       FROM conversations c
       LEFT JOIN departments d ON d.id = c.department_id
       LEFT JOIN users u ON u.id = c.assigned_to
       WHERE c.status <> 'closed' AND COALESCE(c.last_message_at, c.created_at) <= :cutoff`,
      { cutoff }
    );
    for (const conv of rows) {
      const awaiting = (conv.unread || 0) > 0 || conv.last_message_sender === 'contact';
      if (!awaiting) continue;
      const refDate = conv.last_message_at || conv.created_at;
      if (!refDate) continue;
      const refMs = new Date(refDate).getTime();
      if (conv.alert_escalated_for && new Date(conv.alert_escalated_for).getTime() === refMs) continue;
      const waitingMinutes = Math.round((Date.now() - refMs) / 60000);
      await query(
        'UPDATE conversations SET alert_escalated_at = NOW(), alert_escalated_for = :ref WHERE id = :id',
        { ref: new Date(refMs).toISOString().slice(0, 19).replace('T', ' '), id: conv.id }
      );
      publish('alert.escalation', {
        conversationId: conv.id,
        contactName: conv.contact_name || 'Contato',
        departmentName: conv.department_name || null,
        assigneeName: conv.assignee_name || null,
        waitingMinutes,
        redAfterMinutes: red,
      });
    }
  } catch (e) {
    console.warn('[alerts] falha na varredura:', e.message);
  } finally {
    scanning = false;
  }
}

function startAlertEscalation() {
  if (timer) return;
  setTimeout(scanOnce, 5000);
  timer = setInterval(scanOnce, 60000);
  if (timer.unref) timer.unref();
}

module.exports = { startAlertEscalation, scanOnce };
