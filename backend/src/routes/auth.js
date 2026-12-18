const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db');
const { signToken, authRequired, mapUser } = require('../middleware/auth');

const router = express.Router();

function safeUser(user) {
  if (!user) return null;
  const { password, ...rest } = user;
  return rest;
}

router.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'E-mail e senha são obrigatórios.' });
  }

  const rows = await query('SELECT * FROM users WHERE LOWER(email) = LOWER(:email) LIMIT 1', { email });
  const user = mapUser(rows[0]);
  if (!user) return res.status(401).json({ error: 'Credenciais inválidas.' });
  if (!user.active) return res.status(403).json({ error: 'Usuário inativo.' });

  const ok = bcrypt.compareSync(password, user.password);
  if (!ok) return res.status(401).json({ error: 'Credenciais inválidas.' });

  const token = signToken(user);
  return res.json({ token, user: safeUser(user) });
});

router.get('/me', authRequired, async (req, res) => {
  return res.json({ user: safeUser(req.user) });
});

router.put('/me', authRequired, async (req, res) => {
  const { name, avatar } = req.body || {};
  const fields = [];
  const params = { id: req.user.id };
  if (typeof name === 'string' && name.trim()) { fields.push('name = :name'); params.name = name.trim(); }
  if (typeof avatar === 'string') { fields.push('avatar = :avatar'); params.avatar = avatar; }
  if (fields.length > 0) {
    await query(`UPDATE users SET ${fields.join(', ')} WHERE id = :id`, params);
  }
  const rows = await query('SELECT * FROM users WHERE id = :id LIMIT 1', { id: req.user.id });
  return res.json({ user: safeUser(mapUser(rows[0])) });
});

module.exports = router;
