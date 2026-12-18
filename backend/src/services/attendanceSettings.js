// Configurações globais de atendimento (tabela settings, chave 'attendance').
// mode:
//  - 'unique'      conversa única: conversa fechada nunca é reaberta; a próxima
//                  mensagem do contato abre uma conversa nova.
//  - 'reopen_2h'   reabrir em X horas: dentro da janela reutiliza (e reabre se
//                  fechada); depois da janela fecha a antiga e abre uma nova.
//  - 'continuous'  contínua: sempre reutiliza a última conversa do contato.

const { query } = require('../db');

const KEY = 'attendance';
const MODES = ['unique', 'reopen_2h', 'continuous'];
const DEFAULTS = { mode: 'reopen_2h', reopenAfterHours: 2 };

function normalize(raw = {}) {
  const mode = MODES.includes(raw.mode) ? raw.mode : DEFAULTS.mode;
  let hours = Number(raw.reopenAfterHours ?? DEFAULTS.reopenAfterHours);
  if (!Number.isFinite(hours) || hours < 0) hours = DEFAULTS.reopenAfterHours;
  hours = Math.min(hours, 24 * 30);
  return { mode, reopenAfterHours: hours };
}

async function getAttendanceSettings() {
  const rows = await query('SELECT value FROM settings WHERE `key` = :key LIMIT 1', { key: KEY });
  if (!rows.length) return { ...DEFAULTS };
  const val = rows[0].value;
  try {
    return normalize(typeof val === 'string' ? JSON.parse(val) : val || {});
  } catch {
    return { ...DEFAULTS };
  }
}

async function saveAttendanceSettings(patch = {}) {
  const current = await getAttendanceSettings();
  const next = normalize({ ...current, ...patch });
  const value = JSON.stringify(next);
  await query(
    `INSERT INTO settings (\`key\`, value) VALUES (:key, CAST(:value AS JSON))
     ON DUPLICATE KEY UPDATE value = CAST(:value AS JSON)`,
    { key: KEY, value }
  );
  return next;
}

// Política efetiva: definida POR SETOR (departamento). Ordem:
// departamento (da conversa ou da conexão) > padrão global.
// (O override por conexão foi removido: a definição é do setor.)
async function resolveSessionPolicy(connection, departmentId) {
  const global = await getAttendanceSettings();
  const depId = departmentId || connection?.department_id || connection?.departmentId || null;
  let dept = null;
  if (depId) {
    const rows = await query('SELECT session_mode, reopen_after_hours FROM departments WHERE id = :id LIMIT 1', { id: depId });
    dept = rows[0] || null;
  }
  const mode = dept?.session_mode || global.mode;
  const hoursRaw = dept?.reopen_after_hours ?? global.reopenAfterHours;
  const hours = hoursRaw === null || hoursRaw === undefined || hoursRaw === '' ? global.reopenAfterHours : Number(hoursRaw);
  return {
    mode: MODES.includes(mode) ? mode : global.mode,
    reopenAfterHours: Number.isFinite(hours) ? hours : global.reopenAfterHours,
  };
}

module.exports = { MODES, DEFAULTS, normalize, getAttendanceSettings, saveAttendanceSettings, resolveSessionPolicy };
