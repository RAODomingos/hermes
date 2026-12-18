const express = require('express');
const { query } = require('../db');
const { authRequired } = require('../middleware/auth');

const router = express.Router();

router.get('/summary', authRequired, async (_req, res) => {
  const [totals] = await query(`
    SELECT
      COUNT(*) AS total,
      SUM(status = 'open') AS open_count,
      SUM(status = 'pending') AS pending_count,
      SUM(status = 'closed') AS closed_count,
      COALESCE(SUM(unread), 0) AS unread_count,
      SUM(DATE(created_at) = CURDATE()) AS today_conversations
    FROM conversations
  `);

  const [msg] = await query(`
    SELECT COUNT(*) AS today_messages FROM messages WHERE DATE(timestamp) = CURDATE()
  `);

  const [agents] = await query(`
    SELECT COUNT(*) AS agents FROM users WHERE role = 'agent' AND active = 1
  `);

  res.json({
    total: Number(totals.total || 0),
    open: Number(totals.open_count || 0),
    pending: Number(totals.pending_count || 0),
    closed: Number(totals.closed_count || 0),
    unread: Number(totals.unread_count || 0),
    agents: Number(agents.agents || 0),
    todayConversations: Number(totals.today_conversations || 0),
    todayMessages: Number(msg.today_messages || 0),
  });
});

router.get('/by-department', authRequired, async (_req, res) => {
  const rows = await query(`
    SELECT
      d.id,
      d.name,
      d.color,
      COUNT(c.id) AS total,
      SUM(c.status = 'open') AS open_count,
      SUM(c.status = 'pending') AS pending_count,
      SUM(c.status = 'closed') AS closed_count
    FROM departments d
    LEFT JOIN conversations c ON c.department_id = d.id
    GROUP BY d.id, d.name, d.color, d.created_at
    ORDER BY d.created_at ASC
  `);

  const [unassigned] = await query(`
    SELECT
      COUNT(*) AS total,
      SUM(status = 'open') AS open_count,
      SUM(status = 'pending') AS pending_count,
      SUM(status = 'closed') AS closed_count
    FROM conversations
    WHERE department_id IS NULL
  `);

  const result = rows.map((r) => ({
    id: r.id,
    name: r.name,
    color: r.color,
    total: Number(r.total || 0),
    open: Number(r.open_count || 0),
    pending: Number(r.pending_count || 0),
    closed: Number(r.closed_count || 0),
  }));

  if (Number(unassigned.total || 0) > 0) {
    result.push({
      id: null,
      name: 'Sem departamento',
      color: '#94a3b8',
      total: Number(unassigned.total || 0),
      open: Number(unassigned.open_count || 0),
      pending: Number(unassigned.pending_count || 0),
      closed: Number(unassigned.closed_count || 0),
    });
  }

  res.json(result);
});

router.get('/by-agent', authRequired, async (_req, res) => {
  const rows = await query(`
    SELECT
      u.id,
      u.name,
      u.role,
      COUNT(c.id) AS total,
      SUM(c.status = 'open') AS open_count,
      SUM(c.status = 'pending') AS pending_count,
      SUM(c.status = 'closed') AS closed_count
    FROM users u
    LEFT JOIN conversations c ON c.assigned_to = u.id
    WHERE u.active = 1
    GROUP BY u.id, u.name, u.role, u.created_at
    ORDER BY total DESC, u.name ASC
  `);

  res.json(rows.map((r) => ({
    id: r.id,
    name: r.name,
    role: r.role,
    total: Number(r.total || 0),
    open: Number(r.open_count || 0),
    pending: Number(r.pending_count || 0),
    closed: Number(r.closed_count || 0),
  })));
});

router.get('/volume', authRequired, async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 30);

  // Build day list in JS to ensure zero-fill
  const result = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
    result.push({ key, date: label, messages: 0, conversations: 0 });
  }
  const start = result[0].key;

  const msgRows = await query(
    `SELECT DATE(timestamp) AS day, COUNT(*) AS count
     FROM messages
     WHERE DATE(timestamp) >= :start
     GROUP BY DATE(timestamp)`,
    { start }
  );
  const convRows = await query(
    `SELECT DATE(created_at) AS day, COUNT(*) AS count
     FROM conversations
     WHERE DATE(created_at) >= :start
     GROUP BY DATE(created_at)`,
    { start }
  );

  const msgMap = new Map(msgRows.map((r) => [String(r.day).slice(0, 10), Number(r.count)]));
  const convMap = new Map(convRows.map((r) => [String(r.day).slice(0, 10), Number(r.count)]));

  for (const row of result) {
    row.messages = msgMap.get(row.key) || 0;
    row.conversations = convMap.get(row.key) || 0;
  }

  res.json(result.map(({ date, messages, conversations }) => ({ date, messages, conversations })));
});

module.exports = router;
