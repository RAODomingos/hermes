const express = require('express');
const crypto = require('crypto');
const { query } = require('../db');
const { authRequired, adminOnly } = require('../middleware/auth');

const router = express.Router();

const SESSION_MODES = ['unique', 'reopen_2h', 'continuous'];

function sessionFields(body = {}, existing = {}) {
  const mode = body.sessionMode !== undefined
    ? (SESSION_MODES.includes(body.sessionMode) ? body.sessionMode : null)
    : (existing.session_mode || null);
  let hours = body.reopenAfterHours !== undefined
    ? (body.reopenAfterHours === '' || body.reopenAfterHours === null ? null : Number(body.reopenAfterHours))
    : (existing.reopen_after_hours ?? null);
  if (hours !== null && (!Number.isFinite(hours) || hours < 0)) hours = null;
  return { session_mode: mode, reopen_after_hours: hours };
}

function mapDept(row) {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    description: row.description || '',
    sessionMode: row.session_mode || null,
    reopenAfterHours: row.reopen_after_hours ?? null,
    createdAt: row.created_at,
    membersCount: Number(row.members_count || 0),
    openConversations: Number(row.open_conversations || 0),
  };
}

router.get('/', authRequired, async (req, res) => {
  const rows = await query(`
    SELECT d.*,
      (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id) AS members_count,
      (SELECT COUNT(*) FROM conversations c WHERE c.department_id = d.id AND c.status <> 'closed') AS open_conversations
    FROM departments d
    ORDER BY d.created_at ASC
  `);
  res.json(rows.map(mapDept));
});

router.post('/', authRequired, adminOnly, async (req, res) => {
  const { name, color, description } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Nome do departamento é obrigatório.' });
  }
  const dept = {
    id: crypto.randomUUID(),
    name: String(name).trim(),
    color: color || '#3b82f6',
    description: description || '',
    ...sessionFields(req.body || {}),
  };
  await query(
    'INSERT INTO departments (id, name, color, description, session_mode, reopen_after_hours) VALUES (:id, :name, :color, :description, :session_mode, :reopen_after_hours)',
    dept
  );
  const rows = await query('SELECT * FROM departments WHERE id = :id', { id: dept.id });
  res.status(201).json(mapDept({ ...rows[0], members_count: 0, open_conversations: 0 }));
});

router.put('/:id', authRequired, adminOnly, async (req, res) => {
  const existing = await query('SELECT * FROM departments WHERE id = :id LIMIT 1', { id: req.params.id });
  if (existing.length === 0) return res.status(404).json({ error: 'Departamento não encontrado.' });

  const { name, color, description } = req.body || {};
  const next = {
    id: req.params.id,
    name: name !== undefined ? String(name).trim() : existing[0].name,
    color: color !== undefined ? color : existing[0].color,
    description: description !== undefined ? description : existing[0].description,
    ...sessionFields(req.body || {}, existing[0]),
  };
  await query('UPDATE departments SET name=:name, color=:color, description=:description, session_mode=:session_mode, reopen_after_hours=:reopen_after_hours WHERE id=:id', next);
  const rows = await query(`
    SELECT d.*,
      (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id) AS members_count,
      (SELECT COUNT(*) FROM conversations c WHERE c.department_id = d.id AND c.status <> 'closed') AS open_conversations
    FROM departments d WHERE d.id = :id LIMIT 1
  `, { id: req.params.id });
  res.json(mapDept(rows[0]));
});

router.delete('/:id', authRequired, adminOnly, async (req, res) => {
  const existing = await query('SELECT id FROM departments WHERE id = :id LIMIT 1', { id: req.params.id });
  if (existing.length === 0) return res.status(404).json({ error: 'Departamento não encontrado.' });
  await query('DELETE FROM departments WHERE id = :id', { id: req.params.id });
  res.json({ success: true });
});

module.exports = router;
