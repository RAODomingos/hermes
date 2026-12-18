const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { authRequired, adminOnly, mapUser } = require('../middleware/auth');

const router = express.Router();

function safe(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    departmentId: row.department_id,
    departmentName: row.department_name || null,
    avatar: row.avatar || '',
    active: !!row.active,
    createdAt: row.created_at,
  };
}

const baseSelect = `
  SELECT u.*, d.name AS department_name
  FROM users u
  LEFT JOIN departments d ON d.id = u.department_id
`;

router.get('/', authRequired, async (req, res) => {
  const rows = await query(`${baseSelect} ORDER BY u.created_at ASC`);
  res.json(rows.map(safe));
});

router.post('/', authRequired, adminOnly, async (req, res) => {
  const { name, email, password, role, departmentId } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Nome, e-mail e senha são obrigatórios.' });
  }
  const exists = await query('SELECT id FROM users WHERE LOWER(email)=LOWER(:email) LIMIT 1', { email });
  if (exists.length > 0) return res.status(409).json({ error: 'Já existe um usuário com este e-mail.' });

  const user = {
    id: crypto.randomUUID(),
    name: String(name).trim(),
    email: String(email).trim().toLowerCase(),
    password: bcrypt.hashSync(password, 10),
    role: role === 'admin' ? 'admin' : 'agent',
    department_id: departmentId || null,
    avatar: '',
    active: 1,
  };

  await query(
    `INSERT INTO users (id,name,email,password,role,department_id,avatar,active)
     VALUES (:id,:name,:email,:password,:role,:department_id,:avatar,:active)`,
    user
  );

  const rows = await query(`${baseSelect} WHERE u.id = :id LIMIT 1`, { id: user.id });
  res.status(201).json(safe(rows[0]));
});

router.put('/:id', authRequired, adminOnly, async (req, res) => {
  const existingRows = await query('SELECT * FROM users WHERE id = :id LIMIT 1', { id: req.params.id });
  if (existingRows.length === 0) return res.status(404).json({ error: 'Usuário não encontrado.' });
  const existing = existingRows[0];

  const { name, email, password, role, departmentId, active } = req.body || {};
  if (email && email.toLowerCase() !== existing.email.toLowerCase()) {
    const conflict = await query('SELECT id FROM users WHERE LOWER(email)=LOWER(:email) AND id <> :id LIMIT 1', { email, id: req.params.id });
    if (conflict.length > 0) return res.status(409).json({ error: 'Já existe um usuário com este e-mail.' });
  }

  const next = {
    id: req.params.id,
    name: name !== undefined ? String(name).trim() : existing.name,
    email: email !== undefined ? String(email).trim().toLowerCase() : existing.email,
    password: password ? bcrypt.hashSync(password, 10) : existing.password,
    role: role !== undefined ? (role === 'admin' ? 'admin' : 'agent') : existing.role,
    department_id: departmentId !== undefined ? (departmentId || null) : existing.department_id,
    active: active !== undefined ? (active ? 1 : 0) : existing.active,
  };

  await query(
    `UPDATE users SET name=:name, email=:email, password=:password, role=:role, department_id=:department_id, active=:active
     WHERE id=:id`,
    next
  );

  const rows = await query(`${baseSelect} WHERE u.id = :id LIMIT 1`, { id: req.params.id });
  res.json(safe(rows[0]));
});

router.delete('/:id', authRequired, adminOnly, async (req, res) => {
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'Você não pode excluir o próprio usuário.' });
  }
  const existing = await query('SELECT id FROM users WHERE id = :id LIMIT 1', { id: req.params.id });
  if (existing.length === 0) return res.status(404).json({ error: 'Usuário não encontrado.' });
  await query('DELETE FROM users WHERE id = :id', { id: req.params.id });
  res.json({ success: true });
});

module.exports = router;
