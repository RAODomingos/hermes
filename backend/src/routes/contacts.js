const express = require('express');
const { query } = require('../db');
const { authRequired, adminOnly } = require('../middleware/auth');

const router = express.Router();

function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '');
}

function parseTags(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === 'string' && t.trim()) : [];
  } catch {
    return [];
  }
}

function mapContact(row) {
  return {
    phone: row.contact_phone,
    name: row.contact_name,
    email: row.contact_email || '',
    avatarUrl: row.contact_avatar_url || '',
    note: row.customer_note || '',
    tags: parseTags(row.tags),
    conversationsCount: Number(row.conversations_count || 0),
    openConversations: Number(row.open_conversations || 0),
    lastMessageAt: row.last_message_at,
    lastMessage: row.last_message || '',
  };
}

// Lista contatos (derivados das conversas, agrupados por telefone)
router.get('/', authRequired, async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const params = {};
  let where = '';
  if (q) {
    where = `WHERE (LOWER(c.contact_name) LIKE :q OR c.contact_phone LIKE :q2 OR LOWER(COALESCE(c.contact_email,'')) LIKE :q)`;
    params.q = `%${q}%`;
    params.q2 = `%${q.replace(/\D/g, '') || q}%`;
  }
  const rows = await query(`
    SELECT
      c.contact_phone,
      SUBSTRING_INDEX(MAX(CONCAT(DATE_FORMAT(COALESCE(c.last_message_at, c.created_at), '%Y%m%d%H%i%s'), c.contact_name)), SUBSTRING(MAX(CONCAT(DATE_FORMAT(COALESCE(c.last_message_at, c.created_at), '%Y%m%d%H%i%s'), c.contact_name)), 1, 14), -1) AS contact_name,
      MAX(c.contact_email) AS contact_email,
      MAX(c.contact_avatar_url) AS contact_avatar_url,
      MAX(c.customer_note) AS customer_note,
      SUBSTRING_INDEX(MAX(CONCAT(DATE_FORMAT(COALESCE(c.last_message_at, c.created_at), '%Y%m%d%H%i%s'), COALESCE(c.tags, '[]'))), SUBSTRING(MAX(CONCAT(DATE_FORMAT(COALESCE(c.last_message_at, c.created_at), '%Y%m%d%H%i%s'), COALESCE(c.tags, '[]'))), 1, 14), -1) AS tags,
      COUNT(*) AS conversations_count,
      SUM(CASE WHEN c.status <> 'closed' THEN 1 ELSE 0 END) AS open_conversations,
      MAX(c.last_message_at) AS last_message_at,
      SUBSTRING_INDEX(MAX(CONCAT(DATE_FORMAT(COALESCE(c.last_message_at, c.created_at), '%Y%m%d%H%i%s'), COALESCE(c.last_message, ''))), SUBSTRING(MAX(CONCAT(DATE_FORMAT(COALESCE(c.last_message_at, c.created_at), '%Y%m%d%H%i%s'), COALESCE(c.last_message, ''))), 1, 14), -1) AS last_message
    FROM conversations c
    ${where}
    GROUP BY c.contact_phone
    ORDER BY MAX(COALESCE(c.last_message_at, c.created_at)) DESC
    LIMIT 500
  `, params);
  res.json(rows.map(mapContact));
});

// Detalhe + conversas do contato
router.get('/:phone', authRequired, async (req, res) => {
  const phone = decodeURIComponent(req.params.phone || '');
  const norm = normalizePhone(phone);
  if (!norm) return res.status(400).json({ error: 'Telefone inválido.' });

  const rows = await query(`
    SELECT * FROM conversations
    WHERE REPLACE(REPLACE(REPLACE(REPLACE(contact_phone,'+',''),'-',''),' ',''),'(','') LIKE :p
       OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(contact_phone,')',''),'+',''),'-',''),' ',''),'(','') = :norm
    ORDER BY COALESCE(last_message_at, created_at) DESC
  `, { p: `%${norm}%`, norm });

  // fallback simples
  const filtered = rows.length ? rows : await query('SELECT * FROM conversations WHERE contact_phone = :phone ORDER BY COALESCE(last_message_at, created_at) DESC', { phone });

  if (!filtered.length) return res.status(404).json({ error: 'Contato não encontrado.' });

  const latest = filtered[0];
  const contact = {
    phone: latest.contact_phone,
    name: latest.contact_name,
    email: latest.contact_email || '',
    avatarUrl: latest.contact_avatar_url || '',
    note: latest.customer_note || '',
    tags: parseTags(latest.tags),
    conversationsCount: filtered.length,
    openConversations: filtered.filter((c) => c.status !== 'closed').length,
    lastMessageAt: latest.last_message_at,
    lastMessage: latest.last_message || '',
    conversations: filtered.map((c) => ({
      id: c.id,
      status: c.status,
      lastMessage: c.last_message || '',
      lastMessageAt: c.last_message_at,
      createdAt: c.created_at,
      departmentId: c.department_id,
      assignedTo: c.assigned_to,
    })),
  };
  res.json(contact);
});

// Atualiza dados do contato (propaga para todas as conversas do telefone)
router.put('/:phone', authRequired, async (req, res) => {
  const phone = decodeURIComponent(req.params.phone || '');
  const norm = normalizePhone(phone);
  if (!norm) return res.status(400).json({ error: 'Telefone inválido.' });

  const { name, email, note, tags } = req.body || {};
  const fields = [];
  const params = { norm, phone };

  if (name !== undefined) {
    const v = String(name || '').trim();
    if (!v) return res.status(400).json({ error: 'Nome do contato não pode ser vazio.' });
    fields.push('contact_name = :name'); params.name = v;
  }
  if (email !== undefined) {
    const v = String(email || '').trim();
    if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return res.status(400).json({ error: 'E-mail inválido.' });
    fields.push('contact_email = :email'); params.email = v || null;
  }
  if (note !== undefined) {
    const v = String(note || '').trim();
    if (v.length > 2000) return res.status(400).json({ error: 'Comentário muito longo (máx. 2000 caracteres).' });
    fields.push('customer_note = :note'); params.note = v || null;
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
    fields.push('tags = :tags'); params.tags = JSON.stringify(normalized);
  }

  if (fields.length === 0) return res.status(400).json({ error: 'Nenhum campo para atualizar.' });

  // atualiza por telefone (comparação normalizada simples)
  const result = await query(`
    UPDATE conversations SET ${fields.join(', ')}
    WHERE REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(contact_phone,')',''),'+',''),'-',''),' ',''),'(','') = :norm
       OR contact_phone = :phone
  `, params);

  res.json({ success: true, updated: result.affectedRows ?? 0 });
});

module.exports = router;
