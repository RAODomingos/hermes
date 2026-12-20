const express = require('express');
const crypto = require('crypto');
const { query } = require('../db');
const { authRequired, adminOnly } = require('../middleware/auth');

const router = express.Router();

function mapTag(row) {
  return {
    id: row.id,
    name: row.name,
    color: row.color || '#7269ef',
    description: row.description || '',
    createdAt: row.created_at,
  };
}

router.get('/', authRequired, async (_req, res) => {
  const rows = await query(`
    SELECT t.*,
      (SELECT COUNT(DISTINCT c.contact_phone) FROM conversations c WHERE c.tags IS NOT NULL AND JSON_SEARCH(c.tags, 'one', t.name, NULL, '$[*]') IS NOT NULL) AS usage_count
    FROM tags t
    ORDER BY t.name ASC
  `);
  res.json(rows.map((r) => ({ ...mapTag(r), usageCount: Number(r.usage_count || 0) })));
});

router.post('/', authRequired, adminOnly, async (req, res) => {
  const { name, color, description } = req.body || {};
  const trimmed = String(name || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return res.status(400).json({ error: 'Nome da tag é obrigatório.' });
  if (trimmed.length > 40) return res.status(400).json({ error: 'Nome da tag deve ter no máximo 40 caracteres.' });

  const existing = await query('SELECT id FROM tags WHERE LOWER(name) = LOWER(:name) LIMIT 1', { name: trimmed });
  if (existing.length > 0) return res.status(409).json({ error: 'Já existe uma tag com esse nome.' });

  const tag = {
    id: crypto.randomUUID(),
    name: trimmed,
    color: color || '#7269ef',
    description: description ? String(description).trim() : '',
  };
  await query('INSERT INTO tags (id, name, color, description) VALUES (:id, :name, :color, :description)', tag);
  const rows = await query('SELECT * FROM tags WHERE id = :id LIMIT 1', { id: tag.id });
  res.status(201).json({ ...mapTag(rows[0]), usageCount: 0 });
});

router.put('/:id', authRequired, adminOnly, async (req, res) => {
  const existing = await query('SELECT * FROM tags WHERE id = :id LIMIT 1', { id: req.params.id });
  if (existing.length === 0) return res.status(404).json({ error: 'Tag não encontrada.' });

  const { name, color, description } = req.body || {};
  const nextName = name !== undefined ? String(name).trim().replace(/\s+/g, ' ') : existing[0].name;
  if (!nextName) return res.status(400).json({ error: 'Nome da tag é obrigatório.' });
  if (nextName.length > 40) return res.status(400).json({ error: 'Nome da tag deve ter no máximo 40 caracteres.' });

  const dup = await query('SELECT id FROM tags WHERE LOWER(name) = LOWER(:name) AND id <> :id LIMIT 1', { name: nextName, id: req.params.id });
  if (dup.length > 0) return res.status(409).json({ error: 'Já existe uma tag com esse nome.' });

  const next = {
    id: req.params.id,
    name: nextName,
    color: color !== undefined ? (color || '#7269ef') : existing[0].color,
    description: description !== undefined ? String(description || '').trim() : (existing[0].description || ''),
  };
  await query('UPDATE tags SET name=:name, color=:color, description=:description WHERE id=:id', next);

  // Keep conversation tag strings in sync when a tag is renamed.
  if (nextName !== existing[0].name) {
    const convs = await query("SELECT id, tags FROM conversations WHERE tags IS NOT NULL AND JSON_SEARCH(tags, 'one', :oldName, NULL, '$[*]') IS NOT NULL", { oldName: existing[0].name });
    for (const c of convs) {
      let arr = [];
      try { const p = JSON.parse(c.tags); if (Array.isArray(p)) arr = p; } catch { /* ignore */ }
      let changed = false;
      const updated = arr.map((t) => {
        if (String(t).toLowerCase() === String(existing[0].name).toLowerCase()) { changed = true; return nextName; }
        return t;
      });
      if (changed) {
        await query('UPDATE conversations SET tags = :tags WHERE id = :id', { id: c.id, tags: JSON.stringify(updated) });
      }
    }
  }

  const rows = await query('SELECT * FROM tags WHERE id = :id LIMIT 1', { id: req.params.id });
  const usage = await query("SELECT COUNT(DISTINCT contact_phone) AS c FROM conversations WHERE tags IS NOT NULL AND JSON_SEARCH(tags, 'one', :name, NULL, '$[*]') IS NOT NULL", { name: nextName });
  res.json({ ...mapTag(rows[0]), usageCount: Number((usage[0] && usage[0].c) || 0) });
});

router.delete('/:id', authRequired, adminOnly, async (req, res) => {
  const existing = await query('SELECT * FROM tags WHERE id = :id LIMIT 1', { id: req.params.id });
  if (existing.length === 0) return res.status(404).json({ error: 'Tag não encontrada.' });

  // Remove the tag name from conversations that reference it.
  const convs = await query("SELECT id, tags FROM conversations WHERE tags IS NOT NULL AND JSON_SEARCH(tags, 'one', :name, NULL, '$[*]') IS NOT NULL", { name: existing[0].name });
  for (const c of convs) {
    let arr = [];
    try { const p = JSON.parse(c.tags); if (Array.isArray(p)) arr = p; } catch { /* ignore */ }
    const filtered = arr.filter((t) => String(t).toLowerCase() !== String(existing[0].name).toLowerCase());
    if (filtered.length !== arr.length) {
      await query('UPDATE conversations SET tags = :tags WHERE id = :id', { id: c.id, tags: JSON.stringify(filtered) });
    }
  }

  await query('DELETE FROM tags WHERE id = :id', { id: req.params.id });
  res.json({ success: true });
});

module.exports = router;
