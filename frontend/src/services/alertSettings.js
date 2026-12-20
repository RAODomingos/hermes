import { ref } from 'vue';
import api from './api';

// Alertas gerais: som ao receber mensagem + níveis por tempo sem resposta nossa (valem para todos).
// Verde = aguardando (nova/não lida) · Amarelo = >= yellowAfterMinutes · Vermelho = >= redAfterMinutes
export const DEFAULT_ALERT_SETTINGS = { soundEnabled: true, yellowAfterMinutes: 5, redAfterMinutes: 15 };
export const alertSettings = ref({ ...DEFAULT_ALERT_SETTINGS });

export async function fetchAlertSettings() {
  try {
    const { data } = await api.get('/settings/alerts');
    alertSettings.value = { ...DEFAULT_ALERT_SETTINGS, ...data };
  } catch { /* mantém padrões locais */ }
  return alertSettings.value;
}

export async function saveAlertSettings(patch) {
  const { data } = await api.put('/settings/alerts', patch);
  alertSettings.value = { ...DEFAULT_ALERT_SETTINGS, ...data };
  return data;
}

// ---------- Som de alerta (WebAudio, sem arquivo) ----------
let audioCtx = null;
let lastPlayAt = 0;
export function playAlertSound(options = {}) {
  if (!options.force && !alertSettings.value.soundEnabled) return false;
  const now = Date.now();
  if (now - lastPlayAt < 3000) return false; // evita rajada de bipes
  lastPlayAt = now;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const t0 = audioCtx.currentTime;
    [880, 659].forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const start = t0 + i * 0.22;
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + 0.2);
    });
    return true;
  } catch {
    return false;
  }
}

// ---------- Classificação por tempo sem interação nossa ----------
export function waitingMinutes(conv, nowMs = Date.now()) {
  if (!conv) return 0;
  const ref = conv.lastMessageAt || conv.createdAt;
  if (!ref) return 0;
  const mins = (nowMs - new Date(ref).getTime()) / 60000;
  return Number.isFinite(mins) && mins > 0 ? mins : 0;
}

export function alertLevelFor(conv, settings = alertSettings.value, nowMs = Date.now()) {
  if (!conv || conv.status === 'closed') return null;
  const awaiting = (conv.unread || 0) > 0 || conv.lastMessageSender === 'contact';
  if (!awaiting) return null;
  const mins = waitingMinutes(conv, nowMs);
  if (mins >= settings.redAfterMinutes) return 'red';
  if (mins >= settings.yellowAfterMinutes) return 'yellow';
  return 'green';
}

export function formatWaiting(mins) {
  const m = Math.floor(Number(mins) || 0);
  if (m < 1) return '<1min';
  if (m < 60) return m + 'min';
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h}h${rest}min` : `${h}h`;
}
