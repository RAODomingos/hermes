// Configurações de alerta GERAIS (tabela settings, chave 'alerts') — valem para todos os usuários.
// - soundEnabled: tocar som ao receber mensagem do cliente
// - yellowAfterMinutes: sem resposta nossa a partir deste tempo -> nível amarelo
// - redAfterMinutes: a partir deste tempo -> nível vermelho (sempre > yellow)

const { query } = require('../db');

const KEY = 'alerts';
const DEFAULTS = { soundEnabled: true, yellowAfterMinutes: 5, redAfterMinutes: 15, escalationEnabled: true };

function normalize(raw = {}) {
  const soundEnabled = raw.soundEnabled !== false;
  const escalationEnabled = raw.escalationEnabled !== false;
  let yellow = Math.round(Number(raw.yellowAfterMinutes ?? DEFAULTS.yellowAfterMinutes));
  if (!Number.isFinite(yellow)) yellow = DEFAULTS.yellowAfterMinutes;
  yellow = Math.min(1440, Math.max(1, yellow));
  let red = Math.round(Number(raw.redAfterMinutes ?? DEFAULTS.redAfterMinutes));
  if (!Number.isFinite(red)) red = Math.max(DEFAULTS.redAfterMinutes, yellow + 1);
  red = Math.min(10080, Math.max(yellow + 1, red));
  return { soundEnabled, yellowAfterMinutes: yellow, redAfterMinutes: red };
}

async function getAlertSettings() {
  const rows = await query('SELECT value FROM settings WHERE `key` = :key LIMIT 1', { key: KEY });
  if (!rows.length) return { ...DEFAULTS };
  try {
    return normalize(typeof rows[0].value === 'string' ? JSON.parse(rows[0].value) : rows[0].value || {});
  } catch {
    return { ...DEFAULTS };
  }
}

async function saveAlertSettings(patch = {}) {
  const current = await getAlertSettings();
  const next = normalize({ ...current, ...patch });
  const value = JSON.stringify(next);
  await query(
    `INSERT INTO settings (\`key\`, value) VALUES (:key, CAST(:value AS JSON))
     ON DUPLICATE KEY UPDATE value = CAST(:value AS JSON)`,
    { key: KEY, value }
  );
  return next;
}

module.exports = { DEFAULTS, normalize, getAlertSettings, saveAlertSettings };
