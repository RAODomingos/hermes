const jwt = require('jsonwebtoken');
const { query } = require('../db');

const JWT_SECRET = process.env.JWT_SECRET || 'chatzap_dev_secret_change_me';

function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
}

function mapUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    password: row.password,
    role: row.role,
    departmentId: row.department_id,
    avatar: row.avatar || '',
    active: !!row.active,
    createdAt: row.created_at,
  };
}

async function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Token não informado.', code: 'unauthorized' });

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const rows = await query('SELECT * FROM users WHERE id = :id LIMIT 1', { id: payload.sub });
    const user = mapUser(rows[0]);
    if (!user || !user.active) {
      return res.status(401).json({ error: 'Usuário inválido ou inativo.', code: 'unauthorized' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Token inválido.', code: 'unauthorized' });
  }
}

function adminOnly(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Acesso restrito ao administrador.' });
  }
  next();
}

module.exports = { signToken, authRequired, adminOnly, JWT_SECRET, mapUser };
