<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import api from '../services/api';
import { alertSettings, fetchAlertSettings, playAlertSound, alertLevelFor, waitingMinutes, formatWaiting } from '../services/alertSettings';

const route = useRoute();
const router = useRouter();

const loadingList = ref(true);
const loadingMessages = ref(false);
const conversations = ref([]);
const departments = ref([]);
const agents = ref([]);
const connections = ref([]);
const sendError = ref('');
const activeId = ref(null);
const messages = ref([]);
const newMessage = ref('');
const pendingMedia = ref(null); // {type, base64, filename, mimeType, previewUrl, size}
const pendingContact = ref(null); // {name, phone} contato compartilhado selecionado
const showContactPicker = ref(false);
const shareContactSearch = ref('');
const manualContact = ref({ name: '', phone: '' });
const contactError = ref('');
const fileInput = ref(null);
const fileAccept = ref('*/*');
const editingMessageId = ref(null);
const editingText = ref('');
const actionBusy = ref(false);
const showAttach = ref(false);
const isRecording = ref(false);
const recordingSeconds = ref(0);
let mediaRecorder = null;
let mediaStream = null;
let recordingChunks = [];
let recordingTimer = null;
let recordingMime = '';
const sending = ref(false);
const messagesEnd = ref(null);
// Alertas por tempo sem resposta: relógio + polling silencioso de mensagens/não lidas
const nowTick = ref(Date.now());
let tickTimer = null;
let pollTimer = null;
let presenceTimer = null;
let polling = false;
let pollBaselineReady = false;
// Reações (emoji) e responder/citar mensagem
const REACTION_OPTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const openReactionId = ref(null);
const pendingReply = ref(null);
const composerInput = ref(null);
const flashReplyId = ref(null);
const resendingId = ref(null);
const contactPresence = ref(null); // 'typing' | 'recording' | null (do contato, via polling)
const agentPresence = ref(null); // outro atendente digitando/gravando aqui: {userId,userName,state}
let flashReplyTimer = null;

function deptFilterKey() {
  try {
    const u = JSON.parse(localStorage.getItem('chatzap_user') || '{}');
    return `chatzap_conv_dept_filter:${u?.id || 'anon'}`;
  } catch { return 'chatzap_conv_dept_filter:anon'; }
}
function loadStoredDeptIds() {
  try {
    const v = JSON.parse(localStorage.getItem(deptFilterKey()) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch { return []; }
}
// Seleção de departamentos persiste por usuário (localStorage)
const filters = ref({ q: '', status: '', departmentIds: loadStoredDeptIds(), whatsappConnectionId: '' });
// Abas da lista: Abertas (não concluídas) · Aguardando (nova, sem resposta do atendente) · Chatbot · Concluídas
const LIST_TABS = [
  { id: 'open', label: 'Abertas', icon: 'ri-message-3-line' },
  { id: 'waiting', label: 'Aguardando', icon: 'ri-time-line' },
  { id: 'chatbot', label: 'Chatbot', icon: 'ri-robot-line' },
  { id: 'closed', label: 'Concluídas', icon: 'ri-check-double-line' },
];
function listTabKey() {
  try {
    const u = JSON.parse(localStorage.getItem('chatzap_user') || '{}');
    return `chatzap_conv_list_tab:${u?.id || 'anon'}`;
  } catch { return 'chatzap_conv_list_tab:anon'; }
}
function loadStoredListTab() {
  try {
    const v = localStorage.getItem(listTabKey());
    return LIST_TABS.some((t) => t.id === v) ? v : 'open';
  } catch { return 'open'; }
}
const activeListTab = ref(loadStoredListTab());
watch(activeListTab, (v) => {
  try { localStorage.setItem(listTabKey(), v); } catch { /* storage indisponível */ }
});
const showListFilters = ref(false);
const activeFilterCount = computed(() => (filters.value.departmentIds?.length || 0) + (filters.value.whatsappConnectionId ? 1 : 0));
function isAwaitingConversation(c) {
  // Aba Aguardando: somente conversa nova (o cliente falou por último e nenhum atendente respondeu ainda)
  return c.status !== 'closed' && c.lastMessageSender === 'contact' && !(c.agentMessageCount > 0);
}
function matchesListTab(c, tab = activeListTab.value) {
  if (tab === 'waiting') return isAwaitingConversation(c);
  if (tab === 'chatbot') return !!c.chatbot;
  if (tab === 'closed') return c.status === 'closed';
  return c.status !== 'closed';
}
const tabCounts = computed(() => {
  const counts = { open: 0, waiting: 0, chatbot: 0, closed: 0 };
  for (const c of conversations.value) {
    if (c.status !== 'closed') counts.open++;
    if (isAwaitingConversation(c)) counts.waiting++;
    if (c.chatbot) counts.chatbot++;
    if (c.status === 'closed') counts.closed++;
  }
  return counts;
});
const displayedConversations = computed(() => conversations.value.filter((c) => matchesListTab(c)));
function clearListFilters() {
  filters.value.departmentIds = [];
  filters.value.whatsappConnectionId = '';
  loadConversations();
}
// Balão de filtros: fecha ao clicar fora ou no Esc
function closeListFiltersOnOutside(event) {
  if (!showListFilters.value) return;
  const t = event.target;
  if (t.closest && (t.closest('.list-filter-popover') || t.closest('.list-filter-btn'))) return;
  showListFilters.value = false;
}
function onListFiltersKeydown(event) {
  if (event.key === 'Escape') showListFilters.value = false;
}
onMounted(() => {
  document.addEventListener('click', closeListFiltersOnOutside);
  document.addEventListener('keydown', onListFiltersKeydown);
});
onBeforeUnmount(() => {
  document.removeEventListener('click', closeListFiltersOnOutside);
  document.removeEventListener('keydown', onListFiltersKeydown);
});
const showNew = ref(false);
const newConv = ref({ contactName: '', contactPhone: '', departmentId: '', whatsappConnectionId: '' });
const creating = ref(false);
const createError = ref('');
const contactSearch = ref('');
const contactOptions = ref([]);
const contactsLoading = ref(false);
const selectedExistingContact = ref(null);
const showContactSuggestions = ref(false);
// Busca na conversa, transferência e finalizar/reabrir (ações do cabeçalho)
const showSearch = ref(false);
const searchQuery = ref('');
const searchIndex = ref(0);
const searchInput = ref(null);
const showTransfer = ref(false);
const transfer = ref({ type: 'department', departmentId: '', assignedTo: '' });
const transferError = ref('');
const transferBusy = ref(false);
const statusBusy = ref(false);
// Painel do cliente: nome/telefone/e-mail/nota (rascunhos), tags e últimas conversas do cliente
const nameDraft = ref('');
const phoneDraft = ref('');
const emailDraft = ref('');
const avatarBroken = ref(false);
const refreshingAvatar = ref(false);
let lastAvatarRefreshFor = null;
const noteDraft = ref('');
const tagDraft = ref('');
const catalogTags = ref([]);
const customerBusy = ref(false);
const panelError = ref('');
const panelSaved = ref(false);
let panelSavedTimer = null;
const customerHistory = ref([]);
const customerHistoryFor = ref(null);
const loadingHistory = ref(false);
// Painel do cliente: fixo (aberto) em telas largas, deslizante nas demais; preferência persiste
const PROFILE_OPEN_KEY = 'chatzap_conv_profile_open';
function initialProfileOpen() {
  try {
    const v = localStorage.getItem(PROFILE_OPEN_KEY);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch { /* usa o padrão pela largura */ }
  return window.innerWidth >= 1400;
}
const showProfile = ref(initialProfileOpen());
watch(showProfile, (v) => {
  try { localStorage.setItem(PROFILE_OPEN_KEY, v ? '1' : '0'); } catch { /* storage indisponível */ }
});

const activeConversation = computed(() => conversations.value.find((c) => c.id === activeId.value) || null);

const departmentFilterLabel = computed(() => {
  const ids = filters.value.departmentIds || [];
  if (!ids.length) return 'Departamentos';
  if (ids.length === 1) return departments.value.find((d) => d.id === ids[0])?.name || '1 departamento';
  return `${ids.length} departamentos`;
});
function clearDepartmentFilter() {
  filters.value.departmentIds = [];
  loadConversations();
}

function statusLabel(status) {
  return { open: 'Aberto', pending: 'Pendente', closed: 'Fechado' }[status] || status;
}
function statusBadge(status) {
  return { open: 'crm-badge-open', pending: 'crm-badge-pending', closed: 'crm-badge-closed' }[status] || 'crm-badge-closed';
}
function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}
function fmtMsgTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}
function fmtDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
function phoneDigits(phone) {
  return (phone || '').replace(/\D/g, '');
}
function isMedia(m) {
  return ['image', 'video', 'video_note', 'audio', 'voice', 'document', 'sticker', 'contacts'].includes(m.waType);
}
function mediaSrc(m) {
  if (!m.mediaUrl) return '';
  if (/^https?:\/\//i.test(m.mediaUrl)) return m.mediaUrl;
  const base = import.meta.env.VITE_API_URL || '/api';
  const token = localStorage.getItem('chatzap_token') || '';
  return `${base}${m.mediaUrl}?token=${encodeURIComponent(token)}`;
}
function fmtSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}
function mediaIcon(m) {
  return { image: 'ri-image-line', video: 'ri-video-line', video_note: 'ri-video-line', audio: 'ri-music-2-line', voice: 'ri-mic-line', document: 'ri-file-text-line', sticker: 'ri-sticker-line', contacts: 'ri-contacts-book-2-line' }[m.waType] || 'ri-file-line';
}
// Legenda real da mídia (placeholder "[Foto]"/"[Áudio]" não é texto digitado: não exibe nem entra na busca)
function hasCaption(m) {
  const t = String(m?.text || '').trim();
  return Boolean(t && !/^\[.*\]$/.test(t));
}
function contactData(m) {
  if (m?.contact?.name || m?.contact?.phone) return m.contact;
  return { name: m?.filename || 'Contato', phone: '' };
}
// --- Player de áudio da conversa (voz/música): play/pause, waveform clicável, tempos ---
const VOICE_BARS = 28;
const audioEls = new Map();
const audioState = ref({});
watch(messages, (list) => {
  const next = {};
  for (const m of list) {
    if (m.waType === 'audio' || m.waType === 'voice') next[m.id] = audioState.value[m.id] || { playing: false, current: 0, duration: 0 };
  }
  audioState.value = next;
}, { immediate: true });
function setAudioRef(id, el) {
  if (el) audioEls.set(id, el);
  else audioEls.delete(id);
}
function audioInfo(id) {
  return audioState.value[id] || { playing: false, current: 0, duration: 0 };
}
function formatAudioTime(sec) {
  const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function voiceBars(id) {
  let seed = 0;
  for (const ch of String(id || 'audio')) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const bars = [];
  for (let i = 0; i < VOICE_BARS; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    bars.push(7 + Math.round(((seed % 1000) / 1000) * 18));
  }
  return bars;
}
function playedBars(m) {
  const st = audioState.value[m.id];
  if (!st?.duration) return 0;
  return Math.round((st.current / st.duration) * VOICE_BARS);
}
function toggleAudio(m) {
  const el = audioEls.get(m.id);
  if (!el) return;
  if (el.paused) el.play().catch(() => {});
  else el.pause();
}
function seekAudio(m, event) {
  const el = audioEls.get(m.id);
  const st = audioState.value[m.id];
  if (!el || !el.duration || !st) return;
  const rect = event.currentTarget.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  el.currentTime = ratio * el.duration;
  st.current = el.currentTime;
}
function onAudioMeta(m) {
  const el = audioEls.get(m.id);
  const st = audioState.value[m.id];
  if (el && st) st.duration = Number.isFinite(el.duration) ? el.duration : 0;
}
function onAudioTime(m) {
  const el = audioEls.get(m.id);
  const st = audioState.value[m.id];
  if (el && st) st.current = el.currentTime || 0;
}
function onAudioPlay(m) {
  audioEls.forEach((el, id) => {
    if (id !== m.id && !el.paused) el.pause();
    const other = audioState.value[id];
    if (id !== m.id && other) other.playing = false;
  });
  const st = audioState.value[m.id];
  if (st) st.playing = true;
}
function onAudioPause(m) {
  const el = audioEls.get(m.id);
  const st = audioState.value[m.id];
  if (st) { st.playing = false; if (el) st.current = el.currentTime || 0; }
}
function onAudioEnded(m) {
  const st = audioState.value[m.id];
  if (st) { st.playing = false; st.current = 0; }
}
const pinnedMessage = computed(() => messages.value.find((m) => m.pinned && !m.deleted) || null);

function initials(name) {
  return (name || '?').split(' ').filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
}
// Bloco = mensagens consecutivas do mesmo remetente (e mesmo atendente) sem pausa longa.
// Avatar/nome aparecem só uma vez por bloco, em vez de em todas as mensagens.
const GROUP_GAP_MS = 5 * 60 * 1000;
function sameSenderBlock(prev, curr) {
  if (!prev || !curr || prev.sender !== curr.sender) return false;
  if (curr.sender === 'agent' && (prev.senderName || '') !== (curr.senderName || '')) return false;
  const gap = new Date(curr.timestamp).getTime() - new Date(prev.timestamp).getTime();
  return Number.isFinite(gap) && gap >= 0 && gap <= GROUP_GAP_MS;
}
function isGroupStart(idx) {
  return idx === 0 || !sameSenderBlock(messages.value[idx - 1], messages.value[idx]);
}
function isGroupEnd(idx) {
  return idx === messages.value.length - 1 || !sameSenderBlock(messages.value[idx], messages.value[idx + 1]);
}
function senderDisplayName(m) {
  if (!m) return '';
  return m.sender === 'agent' ? (m.senderName || '') : (activeConversation.value?.contactName || '');
}
// ID curto no cabeçalho; clique copia o ID completo
const copiedId = ref(false);
let copiedIdTimer = null;
function shortId(id) {
  return id ? String(id).slice(0, 8) : '';
}
async function copyConversationId() {
  const id = activeConversation.value?.id;
  if (!id) return;
  try {
    await navigator.clipboard.writeText(id);
  } catch { return; }
  copiedId.value = true;
  clearTimeout(copiedIdTimer);
  copiedIdTimer = setTimeout(() => { copiedId.value = false; }, 1500);
}

async function loadConversations(silent = false) {
  if (!silent) loadingList.value = true;
  try {
    const params = {};
    if (filters.value.q) params.q = filters.value.q;
    if (filters.value.status) params.status = filters.value.status;
    if (filters.value.departmentIds?.length) params.departmentIds = filters.value.departmentIds.join(',');
    if (filters.value.whatsappConnectionId) params.whatsappConnectionId = filters.value.whatsappConnectionId;
    const { data } = await api.get('/conversations', { params });
    conversations.value = data;
  } finally {
    if (!silent) loadingList.value = false;
  }
}

// Polling silencioso: lista atualiza sozinha; mensagem nova do cliente toca o som de alerta.
async function pollForNewMessages() {
  if (polling || document.hidden || loadingMessages.value) return;
  polling = true;
  try {
    const prevUnread = new Map(conversations.value.map((c) => [c.id, c.unread || 0]));
    await loadConversations(true);
    let increased = false;
    for (const c of conversations.value) {
      const before = prevUnread.get(c.id);
      if (before !== undefined && (c.unread || 0) > before) increased = true;
      if (before === undefined && pollBaselineReady && (c.unread || 0) > 0) increased = true;
    }
    pollBaselineReady = true;
    if (increased) playAlertSound();
    if (activeId.value) {
      const container = document.querySelector('.chat-conversation');
      const nearBottom = !container || (container.scrollHeight - container.scrollTop - container.clientHeight < 160);
      const beforeIds = new Set(messages.value.map((m) => m.id));
      const { data } = await api.get(`/conversations/${activeId.value}/messages`);
      const fresh = data.filter((m) => !beforeIds.has(m.id));
      messages.value = data;
      const conv = conversations.value.find((c) => c.id === activeId.value);
      if (conv) conv.unread = 0;
      if (fresh.some((m) => m.sender === 'contact')) playAlertSound();
      if (fresh.length && nearBottom) {
        await nextTick();
        scrollBottom();
      }
    }
  } catch { /* polling silencioso: tenta de novo no próximo ciclo */ }
  finally {
    polling = false;
  }
}

async function loadMeta() {
  const [d, u, conns] = await Promise.all([
    api.get('/departments'),
    api.get('/users'),
    api.get('/settings/whatsapp/connections-public').catch(() => ({ data: [] })),
  ]);
  departments.value = d.data;
  agents.value = u.data;
  connections.value = (conns.data || []).filter((c2) => c2.enabled);
}

async function openConversation(id) {
  if (!id) return;
  activeId.value = id;
  showSearch.value = false;
  searchQuery.value = '';
  searchIndex.value = 0;
  showTransfer.value = false;
  pendingReply.value = null;
  openReactionId.value = null;
  pendingContact.value = null;
  showContactPicker.value = false;
  contactPresence.value = null;
  agentPresence.value = null;
  if (route.params.id !== id) router.replace('/conversations/' + id);
  loadingMessages.value = true;
  try {
    const { data } = await api.get(`/conversations/${id}/messages`);
    messages.value = data;
    // Conversa vinda do WhatsApp: tenta importar histórico recente do Orkesio
    const target = conversations.value.find((c2) => c2.id === id);
    if (target?.externalChatId) {
      try {
        const synced = await api.post(`/conversations/${id}/sync-messages?limit=50`);
        if (synced.data?.inserted > 0) {
          const fresh = await api.get(`/conversations/${id}/messages`);
          messages.value = fresh.data;
        }
      } catch { /* sem conexão/histórico: segue só com o local */ }
    }
    const conv = conversations.value.find((c) => c.id === id);
    if (conv) conv.unread = 0;
    if (conv?.externalChatId && conv?.whatsappConnectionId && !conv.contactAvatarUrl) refreshAvatar(id, false);
  } finally {
    loadingMessages.value = false;
    await nextTick();
    scrollBottom();
  }
}

function inferMediaType(file) {
  const mime = file.type || '';
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return mime.includes('ogg') || mime.includes('opus') ? 'voice' : 'audio';
  return 'document';
}
function pickFile(kind) {
  sendError.value = '';
  fileAccept.value = { image: 'image/*', video: 'video/*', audio: 'audio/*', voice: 'audio/*', file: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,.csv' }[kind] || '*/*';
  pendingMedia.value = { _kind: kind };
  nextTick(() => fileInput.value && fileInput.value.click());
}
function onFilePicked(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (!file) { pendingMedia.value = null; return; }
  if (file.size > 24 * 1024 * 1024) {
    sendError.value = 'Arquivo grande demais (máx. ~24MB no envio).';
    pendingMedia.value = null;
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = String(reader.result || '');
    const type = inferMediaType(file);
    pendingContact.value = null;
    pendingMedia.value = {
      type,
      base64: dataUrl.split(',')[1] || '',
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
      previewUrl: (type === 'image' || type === 'video' || type === 'audio' || type === 'voice') ? dataUrl : null,
    };
  };
  reader.readAsDataURL(file);
}
function removePendingMedia() { pendingMedia.value = null; }

// ---- Anexo (clips) ----
function toggleAttach() {
  sendError.value = '';
  showAttach.value = !showAttach.value;
}
function chooseAttach(kind) {
  showAttach.value = false;
  if (kind === 'record') { startRecording(); return; }
  if (kind === 'contact') {
    shareContactSearch.value = '';
    contactError.value = '';
    showContactPicker.value = true;
    loadContactOptions();
    return;
  }
  pickFile(kind);
}
// Contatos para compartilhar: catálogo (/contacts) + clientes das conversas, deduplicados por telefone
const shareContactOptions = computed(() => {
  const byPhone = new Map();
  for (const c of contactOptions.value || []) {
    const digits = phoneDigits(c.phone);
    if (digits && !byPhone.has(digits)) byPhone.set(digits, { name: c.name || digits, phone: c.phone });
  }
  for (const c of conversations.value) {
    const digits = phoneDigits(c.contactPhone);
    if (digits && !byPhone.has(digits)) byPhone.set(digits, { name: c.contactName || digits, phone: c.contactPhone });
  }
  return [...byPhone.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
});
const filteredContacts = computed(() => {
  const q = shareContactSearch.value.trim().toLowerCase();
  const qDigits = phoneDigits(q);
  if (!q) return shareContactOptions.value;
  return shareContactOptions.value.filter((c) => c.name.toLowerCase().includes(q) || (qDigits && phoneDigits(c.phone).includes(qDigits)));
});
function pickContact(c) {
  pendingContact.value = { name: c.name, phone: c.phone };
  pendingMedia.value = null;
  showContactPicker.value = false;
  nextTick(() => composerInput.value?.focus());
}
function removePendingContact() {
  pendingContact.value = null;
}
function onManualPhoneInput(event) {
  manualContact.value.phone = formatPhone(event.target.value);
}
function useManualContact() {
  const name = manualContact.value.name.trim().replace(/\s+/g, ' ');
  const digits = phoneDigits(manualContact.value.phone);
  if (!name || digits.length < 10) {
    contactError.value = 'Informe nome e telefone com DDD (mínimo 10 dígitos).';
    return;
  }
  contactError.value = '';
  pickContact({ name, phone: manualContact.value.phone.trim() });
  manualContact.value = { name: '', phone: '' };
}
function fmtDuration(sec) {
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}
function stopStreamTracks() {
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  if (recordingTimer) { clearInterval(recordingTimer); recordingTimer = null; }
}
async function startRecording() {
  sendError.value = '';
  pendingMedia.value = null;
  pendingContact.value = null;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    sendError.value = 'Este navegador não suporta gravação de áudio. Use Chrome/Edge ou envie um arquivo.';
    return;
  }
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    sendError.value = 'Sem acesso ao microfone. Permita o acesso no navegador para gravar o áudio.';
    return;
  }
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  recordingMime = candidates.find((c) => { try { return MediaRecorder.isTypeSupported(c); } catch { return false; } }) || '';
  try {
    mediaRecorder = recordingMime ? new MediaRecorder(mediaStream, { mimeType: recordingMime }) : new MediaRecorder(mediaStream);
  } catch {
    mediaRecorder = new MediaRecorder(mediaStream);
  }
  recordingMime = mediaRecorder.mimeType || recordingMime || 'audio/webm';
  recordingChunks = [];
  mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size) recordingChunks.push(e.data); };
  mediaRecorder.onstop = () => {
    stopStreamTracks();
    isRecording.value = false;
    const blob = new Blob(recordingChunks, { type: recordingMime });
    recordingChunks = [];
    if (!blob.size) return;
    const ext = recordingMime.includes('ogg') ? 'ogg' : recordingMime.includes('mp4') ? 'm4a' : 'webm';
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      pendingMedia.value = {
        type: 'voice',
        base64: dataUrl.split(',')[1] || '',
        filename: `audio-${Date.now()}.${ext}`,
        mimeType: recordingMime,
        size: blob.size,
        previewUrl: URL.createObjectURL(blob),
        recorded: true,
        duration: recordingSeconds.value,
      };
    };
    reader.readAsDataURL(blob);
  };
  mediaRecorder.start();
  isRecording.value = true;
  notifyPresence('recording');
  recordingSeconds.value = 0;
  recordingTimer = setInterval(() => { recordingSeconds.value += 1; }, 1000);
}
function stopRecording() {
  notifyPresence('paused');
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  else { stopStreamTracks(); isRecording.value = false; }
}
function cancelRecording() {
  notifyPresence('paused');
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.onstop = null;
    mediaRecorder.stop();
  }
  recordingChunks = [];
  stopStreamTracks();
  isRecording.value = false;
  recordingSeconds.value = 0;
}
onBeforeUnmount(() => {
  cancelRecording();
  if (tickTimer) clearInterval(tickTimer);
  if (pollTimer) clearInterval(pollTimer);
  if (presenceTimer) clearInterval(presenceTimer);
});

function scrollBottom() {
  if (messagesEnd.value) messagesEnd.value.scrollIntoView({ behavior: 'smooth' });
}

async function sendMessage() {
  const text = newMessage.value.trim();
  const media = pendingMedia.value && pendingMedia.value.base64 ? pendingMedia.value : null;
  const contact = pendingContact.value;
  if ((!text && !media && !contact) || !activeId.value || sending.value) return;
  sending.value = true;
  try {
    sendError.value = '';
    const reply = pendingReply.value;
    const payload = media
      ? { text: text || undefined, type: media.type, base64: media.base64, filename: media.filename, mimeType: media.mimeType, ...(reply ? { replyToId: reply.id } : {}) }
      : contact
        ? { type: 'contacts', contact: { name: contact.name, phone: contact.phone }, ...(reply ? { replyToId: reply.id } : {}) }
        : { text, ...(reply ? { replyToId: reply.id } : {}) };
    const { data } = await api.post(`/conversations/${activeId.value}/messages`, payload);
    messages.value.push(data);
    pendingReply.value = null;
    pendingContact.value = null;
    if (typingNotified) { typingNotified = false; notifyPresence('paused'); }
    if (data.whatsappSend && !data.whatsappSend.ok && !data.whatsappSend.skipped) {
      sendError.value = 'Mensagem salva no CRM, mas falhou no WhatsApp: ' + (data.whatsappSend.error || 'erro desconhecido');
    }
    newMessage.value = '';
    pendingMedia.value = null;
    const conv = conversations.value.find((c) => c.id === activeId.value);
    if (conv) {
      conv.lastMessage = data.text;
      conv.lastMessageAt = data.timestamp;
      if (conv.status === 'closed') conv.status = 'open';
      if (data.assignedTo !== undefined) {
        conv.assignedTo = data.assignedTo;
        if (data.assigneeName) conv.assigneeName = data.assigneeName;
      }
    }
    conversations.value.sort((a, b) => new Date(b.lastMessageAt || b.createdAt) - new Date(a.lastMessageAt || a.createdAt));
    await nextTick();
    scrollBottom();
  } finally {
    sending.value = false;
  }
}

// --- Reenviar mensagem que falhou no WhatsApp ---
async function resendMessage(m) {
  if (!m || resendingId.value || m.sender !== 'agent' || m.externalStatus !== 'failed') return;
  resendingId.value = m.id;
  sendError.value = '';
  try {
    const { data } = await api.post(`/conversations/${activeId.value}/messages/${m.id}/resend`, {});
    const idx = messages.value.findIndex((x) => x.id === m.id);
    if (idx >= 0) messages.value[idx] = { ...messages.value[idx], ...data };
    if (data.assignedTo !== undefined) {
      const conv = conversations.value.find((c) => c.id === activeId.value);
      if (conv) {
        conv.assignedTo = data.assignedTo;
        if (data.assigneeName) conv.assigneeName = data.assigneeName;
      }
    }
    if (data.whatsappSend && !data.whatsappSend.ok && !data.whatsappSend.skipped) {
      sendError.value = 'Reenvio falhou no WhatsApp: ' + (data.whatsappSend.error || 'erro desconhecido');
    }
  } catch (err) {
    sendError.value = err.response?.data?.error || err.response?.data?.message || 'Não foi possível reenviar a mensagem.';
  } finally {
    resendingId.value = null;
  }
}

// --- Presença: avisar o contato (digitando/gravando) e saber a do contato ---
let lastTypingSentAt = 0;
let typingNotified = false;
function notifyPresence(state) {
  if (!activeId.value) return;
  // Cliente vê digitando/gravando no WhatsApp dele...
  api.post(`/conversations/${activeId.value}/presence`, { state }).catch(() => {});
  // ...e a equipe vê neste CRM via SSE/polling de presença interna.
  api.post(`/conversations/${activeId.value}/agent-presence`, { state }).catch(() => {});
}
function onComposerInput() {
  if (!activeId.value) return;
  if (newMessage.value.trim()) {
    const now = Date.now();
    if (now - lastTypingSentAt >= 8000) {
      lastTypingSentAt = now;
      typingNotified = true;
      notifyPresence('typing');
    }
  } else if (typingNotified) {
    typingNotified = false;
    notifyPresence('paused');
  }
}
async function pollPresence() {
  if (!activeId.value || loadingMessages.value) return;
  try {
    const { data } = await api.get(`/conversations/${activeId.value}/presence`);
    const next = data?.state || null;
    const was = contactPresence.value;
    contactPresence.value = next;
    agentPresence.value = data?.agent || null;
    if (!was && next) {
      const container = document.querySelector('.chat-conversation');
      if (container && container.scrollHeight - container.scrollTop - container.clientHeight < 160) {
        await nextTick();
        scrollBottom();
      }
    }
  } catch { /* silencioso */ }
}

// Tempo real (SSE via AppLayout): qualquer evento de mensagem/presença atualiza esta tela na hora.
function onRealtimeEvent(event) {
  const evt = event.detail || {};
  if (evt.type === 'agent-presence') {
    if (evt.conversationId === activeId.value) {
      agentPresence.value = evt.state === 'paused' ? null : { userId: evt.userId, userName: evt.userName, state: evt.state };
    }
    return;
  }
  if (evt.type === 'presence') {
    if (evt.conversationId === activeId.value) pollPresence();
    return;
  }
  if (evt.type && evt.type.startsWith('message.')) {
    pollForNewMessages();
  }
}
onMounted(() => window.addEventListener('chatzap-realtime', onRealtimeEvent));
onBeforeUnmount(() => window.removeEventListener('chatzap-realtime', onRealtimeEvent));

function startEdit(m) {
  if (!m || m.sender !== 'agent' || m.deleted || m.waType === 'contacts') return;
  editingMessageId.value = m.id;
  // Mídia sem legenda guarda placeholder ([Foto], [Vídeo]...): começa vazio.
  editingText.value = isMedia(m) && /^\[.*\]$/.test(m.text || '') ? '' : (m.text || '');
}
function cancelEdit() { editingMessageId.value = null; editingText.value = ''; }
async function saveEdit(m) {
  if (!m || m.sender !== 'agent') return;
  const text = editingText.value.trim();
  if (!text || actionBusy.value) return;
  actionBusy.value = true; sendError.value = '';
  try {
    const { data } = await api.patch(`/conversations/${activeId.value}/messages/${m.id}`, { text });
    const idx = messages.value.findIndex((x) => x.id === m.id);
    if (idx >= 0) messages.value[idx] = { ...messages.value[idx], ...data };
    cancelEdit();
  } catch (err) {
    sendError.value = err.response?.data?.error || 'Não foi possível editar a mensagem.';
  } finally { actionBusy.value = false; }
}
async function deleteMsg(m) {
  if (!m || m.sender !== 'agent' || m.deleted) return;
  if (!confirm('Apagar esta mensagem para todos (WhatsApp)?')) return;
  actionBusy.value = true; sendError.value = '';
  try {
    const { data } = await api.delete(`/conversations/${activeId.value}/messages/${m.id}`);
    const idx = messages.value.findIndex((x) => x.id === m.id);
    if (idx >= 0) messages.value[idx] = { ...messages.value[idx], ...data };
    if (data.whatsappDelete && !data.whatsappDelete.ok && !data.whatsappDelete.skipped) {
      sendError.value = 'Mensagem apagada aqui, mas o WhatsApp avisou: ' + data.whatsappDelete.error;
    }
  } catch (err) {
    sendError.value = err.response?.data?.error || 'Não foi possível apagar a mensagem.';
  } finally { actionBusy.value = false; }
}
// --- Reações com emoji ---
function toggleReactionPicker(m, event) {
  if (event) event.stopPropagation();
  openReactionId.value = openReactionId.value === m.id ? null : m.id;
}
function closeReactionPickerOnOutside(event) {
  if (!openReactionId.value) return;
  const t = event.target;
  if (t.closest && (t.closest('.msg-reaction-picker') || t.closest('.msg-react-btn'))) return;
  openReactionId.value = null;
}
onMounted(() => document.addEventListener('click', closeReactionPickerOnOutside));
onBeforeUnmount(() => document.removeEventListener('click', closeReactionPickerOnOutside));
async function reactToMessage(m, emoji) {
  if (actionBusy.value) return;
  actionBusy.value = true;
  sendError.value = '';
  try {
    const { data } = await api.patch(`/conversations/${activeId.value}/messages/${m.id}/reaction`, { emoji });
    const idx = messages.value.findIndex((x) => x.id === m.id);
    if (idx >= 0) messages.value[idx] = { ...messages.value[idx], ...data };
    openReactionId.value = null;
  } catch (err) {
    sendError.value = err.response?.data?.error || 'Não foi possível reagir à mensagem.';
  } finally {
    actionBusy.value = false;
  }
}

// --- Responder/citar mensagem ---
function quoteText(m) {
  if (!m) return '';
  if (isMedia(m)) {
    if (hasCaption(m)) return m.text;
    return { image: '[Foto]', video: '[Vídeo]', video_note: '[Vídeo]', audio: '[Áudio]', voice: '[Áudio]', document: '[Documento]', sticker: '[Figurinha]', contacts: '[Contato]' }[m.waType] || m.filename || '[Mídia]';
  }
  return m.text || '';
}
function replyQuote(m) {
  if (!m?.replyTo) return null;
  const target = messages.value.find((x) => x.id === m.replyTo.id);
  if (target) return { id: target.id, senderName: target.senderName || m.replyTo.senderName, text: quoteText(target) };
  return m.replyTo;
}
function replyToMessage(m) {
  pendingReply.value = { id: m.id, senderName: senderDisplayName(m) || m.senderName || '', text: quoteText(m) };
  openReactionId.value = null;
  nextTick(() => composerInput.value?.focus());
}
function cancelReply() {
  pendingReply.value = null;
}
function scrollToReplied(m) {
  const q = replyQuote(m);
  if (!q) return;
  const el = document.getElementById('msg-' + q.id);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  flashReplyId.value = q.id;
  clearTimeout(flashReplyTimer);
  flashReplyTimer = setTimeout(() => { flashReplyId.value = null; }, 1800);
}

async function togglePin(m) {
  actionBusy.value = true; sendError.value = '';
  try {
    const { data } = await api.post(`/conversations/${activeId.value}/messages/${m.id}/pin`, { pinned: !m.pinned, durationDays: 7 });
    messages.value = messages.value.map((x) => (x.id === m.id ? { ...x, ...data } : data.pinned ? { ...x, pinned: false, pinnedUntil: null } : x));
    if (data.whatsappPin && !data.whatsappPin.ok && !data.whatsappPin.skipped) {
      sendError.value = 'Fixada aqui no CRM, mas o WhatsApp avisou: ' + data.whatsappPin.error;
    }
  } catch (err) {
    sendError.value = err.response?.data?.error || 'Não foi possível fixar a mensagem.';
  } finally { actionBusy.value = false; }
}

async function patchConversation(patch) {
  if (!activeId.value) return false;
  try {
    const { data } = await api.patch(`/conversations/${activeId.value}`, patch);
    const idx = conversations.value.findIndex((c) => c.id === activeId.value);
    if (idx !== -1) conversations.value[idx] = data;
    return true;
  } catch (err) {
    sendError.value = err.response?.data?.error || 'Não foi possível atualizar a conversa.';
    return false;
  }
}

// --- Finalizar / reabrir ---
async function toggleResolved() {
  const conv = activeConversation.value;
  if (!conv || statusBusy.value) return;
  statusBusy.value = true;
  try {
    await patchConversation({ status: conv.status === 'closed' ? 'open' : 'closed' });
  } finally {
    statusBusy.value = false;
  }
}

// --- Busca na conversa ---
const searchMatches = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (q.length < 2) return [];
  const out = [];
  messages.value.forEach((m, i) => {
    const hay = `${hasCaption(m) ? m.text : ''} ${m.filename || ''}`.toLowerCase();
    if (hay.includes(q)) out.push(i);
  });
  return out;
});
function messageParts(text) {
  const raw = text || '';
  const q = searchQuery.value.trim();
  if (q.length < 2 || !raw) return [{ text: raw, match: false }];
  const lower = raw.toLowerCase();
  const needle = q.toLowerCase();
  const parts = [];
  let pos = 0;
  for (;;) {
    const hit = lower.indexOf(needle, pos);
    if (hit === -1) {
      parts.push({ text: raw.slice(pos), match: false });
      break;
    }
    if (hit > pos) parts.push({ text: raw.slice(pos, hit), match: false });
    parts.push({ text: raw.slice(hit, hit + needle.length), match: true });
    pos = hit + needle.length;
  }
  return parts;
}
function isActiveMatch(msgIdx) {
  return showSearch.value && searchMatches.value[searchIndex.value] === msgIdx;
}
async function scrollToCurrentMatch() {
  const msgIdx = searchMatches.value[searchIndex.value];
  if (msgIdx === undefined) return;
  await nextTick();
  const el = document.getElementById('msg-' + messages.value[msgIdx]?.id);
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function stepSearch(dir) {
  const total = searchMatches.value.length;
  if (!total) return;
  searchIndex.value = (searchIndex.value + dir + total) % total;
  scrollToCurrentMatch();
}
watch(searchQuery, () => {
  searchIndex.value = 0;
  scrollToCurrentMatch();
});
async function toggleSearch() {
  showSearch.value = !showSearch.value;
  if (showSearch.value) {
    await nextTick();
    searchInput.value?.focus();
    searchInput.value?.select();
  } else {
    searchQuery.value = '';
    searchIndex.value = 0;
  }
}
function closeSearch() {
  showSearch.value = false;
  searchQuery.value = '';
  searchIndex.value = 0;
}

// --- Transferência (setor ou usuário) ---
const transferTargetId = computed(() => (transfer.value.type === 'department' ? transfer.value.departmentId : transfer.value.assignedTo));
const isSameTransferTarget = computed(() => {
  const conv = activeConversation.value;
  if (!conv || !transferTargetId.value) return false;
  return transfer.value.type === 'department'
    ? conv.departmentId === transferTargetId.value
    : conv.assignedTo === transferTargetId.value;
});
function openTransfer() {
  transferError.value = '';
  transfer.value = {
    type: 'department',
    departmentId: activeConversation.value?.departmentId || '',
    assignedTo: '',
  };
  showTransfer.value = true;
}
async function confirmTransfer() {
  const target = transferTargetId.value;
  if (!target || isSameTransferTarget.value || transferBusy.value) return;
  transferBusy.value = true;
  transferError.value = '';
  try {
    // Para setor: limpa o responsável (entra na fila). Para usuário: mantém o setor.
    const patch = transfer.value.type === 'department'
      ? { departmentId: target, assignedTo: null }
      : { assignedTo: target };
    const ok = await patchConversation(patch);
    if (ok) showTransfer.value = false;
    else transferError.value = 'Não foi possível transferir a conversa. Tente novamente.';
  } finally {
    transferBusy.value = false;
  }
}

// --- Painel do cliente: histórico, e-mail/foto, comentário interno e tags ---
const customerConversations = computed(() => {
  const conv = activeConversation.value;
  if (!conv) return [];
  if (customerHistoryFor.value === conv.id && customerHistory.value.length) return customerHistory.value;
  const digits = phoneDigits(conv.contactPhone);
  return conversations.value
    .filter((c) => c.id === conv.id || (digits && phoneDigits(c.contactPhone) === digits))
    .sort((a, b) => new Date(b.lastMessageAt || b.createdAt || 0) - new Date(a.lastMessageAt || a.createdAt || 0))
    .slice(0, 10);
});
async function loadCustomerHistory(id) {
  if (!id) return;
  customerHistoryFor.value = id;
  loadingHistory.value = true;
  try {
    const { data } = await api.get(`/conversations/${id}/customer-history`);
    if (activeId.value === id) customerHistory.value = Array.isArray(data) ? data : [];
  } catch {
    if (activeId.value === id) { customerHistory.value = []; customerHistoryFor.value = null; }
  } finally {
    if (activeId.value === id) loadingHistory.value = false;
  }
}
watch(activeId, (id) => { if (id) loadCustomerHistory(id); });
let lastPanelConvId = null;
watch(activeConversation, (conv) => {
  if (conv?.id === lastPanelConvId) return;
  lastPanelConvId = conv?.id || null;
  nameDraft.value = conv?.contactName || '';
  phoneDraft.value = formatPhone(conv?.contactPhone || '');
  emailDraft.value = conv?.contactEmail || '';
  noteDraft.value = conv?.customerNote || '';
  tagDraft.value = '';
  panelError.value = '';
  avatarBroken.value = false;
});
async function saveCustomerField(patch) {
  customerBusy.value = true;
  panelError.value = '';
  try {
    const ok = await patchConversation(patch);
    if (ok) {
      panelSaved.value = true;
      clearTimeout(panelSavedTimer);
      panelSavedTimer = setTimeout(() => { panelSaved.value = false; }, 1800);
      if (activeId.value) loadCustomerHistory(activeId.value);
    } else {
      panelError.value = 'Não foi possível salvar. Tente novamente.';
    }
    return ok;
  } finally {
    customerBusy.value = false;
  }
}
async function saveEmail() {
  const conv = activeConversation.value;
  if (!conv || customerBusy.value) return;
  const value = emailDraft.value.trim();
  if (value === (conv.contactEmail || '')) return;
  if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value)) {
    panelError.value = 'E-mail inválido.';
    emailDraft.value = conv.contactEmail || '';
    return;
  }
  await saveCustomerField({ contactEmail: value || null });
}
async function saveName() {
  const conv = activeConversation.value;
  if (!conv || customerBusy.value) return;
  const value = nameDraft.value.trim().replace(/\s+/g, ' ');
  if (!value) {
    panelError.value = 'Nome do cliente não pode ficar vazio.';
    nameDraft.value = conv.contactName || '';
    return;
  }
  if (value === (conv.contactName || '')) return;
  nameDraft.value = value;
  await saveCustomerField({ contactName: value });
}
// Máscara: +55 11 98888-1001 (com DDI) ou 11 98888-1001 / 11 3333-4444 (sem DDI)
function formatPhone(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  let prefix = '';
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    prefix = '+55 ';
    digits = digits.slice(2);
  }
  if (digits.length <= 2) return prefix + digits;
  const dd = digits.slice(0, 2);
  const rest = digits.slice(2);
  if (digits.length <= 10) return prefix + dd + ' ' + (rest.length > 4 ? rest.slice(0, 4) + '-' + rest.slice(4) : rest);
  return prefix + dd + ' ' + rest.slice(0, 5) + (rest.length > 5 ? '-' + rest.slice(5) : '');
}
function onPhoneInput(event) {
  phoneDraft.value = formatPhone(event.target.value);
}
async function savePhone() {
  const conv = activeConversation.value;
  if (!conv || customerBusy.value) return;
  const value = phoneDraft.value.trim();
  if (phoneDigits(value) === phoneDigits(conv.contactPhone)) {
    phoneDraft.value = formatPhone(conv.contactPhone);
    return;
  }
  const digits = phoneDigits(value);
  if (digits.length < 10 || digits.length > 15) {
    panelError.value = 'Telefone inválido (use DDD + número).';
    phoneDraft.value = formatPhone(conv.contactPhone);
    return;
  }
  await saveCustomerField({ contactPhone: value });
}
// Foto vem do WhatsApp (Orkesio): busca atualizada em segundo plano, sem edição manual.
async function refreshAvatar(id, force = false) {
  const convId = id || activeId.value;
  if (!convId || refreshingAvatar.value) return;
  if (!force && lastAvatarRefreshFor === convId) return;
  lastAvatarRefreshFor = convId;
  refreshingAvatar.value = true;
  try {
    const { data } = await api.post(`/conversations/${convId}/refresh-avatar`, { force });
    const idx = conversations.value.findIndex((c) => c.id === convId);
    if (idx !== -1) conversations.value[idx] = { ...conversations.value[idx], ...data };
    if (data?.contactAvatarUrl) avatarBroken.value = false;
  } catch { /* sem conexão/foto no WhatsApp: mantém iniciais */ }
    finally {
    if (activeId.value === convId) refreshingAvatar.value = false;
  }
}
function onAvatarError() {
  avatarBroken.value = true;
  // URL temporária do WhatsApp pode ter expirado: tenta uma nova (uma vez por conversa)
  if (activeId.value && lastAvatarRefreshFor !== activeId.value) refreshAvatar(activeId.value, true);
}
async function saveNote() {
  const conv = activeConversation.value;
  if (!conv || customerBusy.value) return;
  const value = noteDraft.value.trim();
  if (value === (conv.customerNote || '')) return;
  noteDraft.value = value;
  await saveCustomerField({ customerNote: value });
}
const currentTags = computed(() => activeConversation.value?.tags || []);
const catalogTagMap = computed(() => {
  const map = new Map();
  for (const t of catalogTags.value) map.set(String(t.name || '').toLowerCase(), t);
  return map;
});
function tagColor(name) {
  return catalogTagMap.value.get(String(name || '').toLowerCase())?.color || '#7269ef';
}
const tagSuggestions = computed(() => {
  const q = tagDraft.value.trim().toLowerCase();
  return catalogTags.value
    .filter((t) => !currentTags.value.some((ct) => String(ct).toLowerCase() === String(t.name).toLowerCase()))
    .filter((t) => !q || String(t.name).toLowerCase().includes(q))
    .slice(0, 8);
});
async function loadCatalogTags() {
  try {
    const { data } = await api.get('/tags');
    catalogTags.value = Array.isArray(data) ? data : [];
  } catch {
    /* catálogo opcional: painel continua funcionando com tags livres */
  }
}
onMounted(loadCatalogTags);
async function addTag(name) {
  if (customerBusy.value) return;
  const raw = typeof name === 'string' ? name : tagDraft.value;
  const tag = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!tag) return;
  if (tag.length > 40) { panelError.value = 'Tag muito longa (máx. 40 caracteres).'; return; }
  if (currentTags.value.some((t) => t.toLowerCase() === tag.toLowerCase())) {
    panelError.value = 'Essa tag já existe.';
    return;
  }
  tagDraft.value = '';
  await saveCustomerField({ tags: [...currentTags.value, tag] });
}
async function removeTag(tag) {
  if (customerBusy.value) return;
  await saveCustomerField({ tags: currentTags.value.filter((t) => t !== tag) });
}

async function loadContactOptions() {
  contactsLoading.value = true;
  try {
    const { data } = await api.get('/contacts');
    contactOptions.value = Array.isArray(data) ? data : [];
  } catch {
    contactOptions.value = [];
  } finally {
    contactsLoading.value = false;
  }
}

function openNewConversation() {
  createError.value = '';
  contactSearch.value = '';
  selectedExistingContact.value = null;
  showContactSuggestions.value = false;
  newConv.value = { contactName: '', contactPhone: '', departmentId: '', whatsappConnectionId: '' };
  showNew.value = true;
  loadContactOptions();
}

const filteredContactOptions = computed(() => {
  const q = contactSearch.value.trim().toLowerCase();
  const list = contactOptions.value || [];
  if (!q) return list.slice(0, 8);
  const digits = q.replace(/\D/g, '');
  return list.filter((c) => {
    const name = String(c.name || '').toLowerCase();
    const phone = String(c.phone || '').toLowerCase();
    const email = String(c.email || '').toLowerCase();
    return name.includes(q) || phone.includes(q) || email.includes(q) || (digits && phone.replace(/\D/g, '').includes(digits));
  }).slice(0, 8);
});

function selectExistingContact(contact) {
  selectedExistingContact.value = contact;
  newConv.value.contactName = contact.name || '';
  newConv.value.contactPhone = contact.phone || '';
  contactSearch.value = contact.name || contact.phone || '';
  createError.value = '';
  showContactSuggestions.value = false;
}

function clearSelectedContact() {
  selectedExistingContact.value = null;
  newConv.value.contactName = '';
  newConv.value.contactPhone = '';
  contactSearch.value = '';
  showContactSuggestions.value = true;
}

function onContactSearchInput() {
  if (selectedExistingContact.value) return;
  showContactSuggestions.value = true;
  // se estava preenchido manualmente, mantém; só limpa seleção (já não tem)
}

function hideContactSuggestions() {
  // pequeno delay para permitir clique na sugestão
  setTimeout(() => { showContactSuggestions.value = false; }, 150);
}

async function createConversation() {
  createError.value = '';
  if (!newConv.value.contactName.trim() || !newConv.value.contactPhone.trim()) {
    createError.value = 'Informe nome e telefone do contato.';
    return;
  }
  creating.value = true;
  try {
    const { data } = await api.post('/conversations', newConv.value);
    showNew.value = false;
    newConv.value = { contactName: '', contactPhone: '', departmentId: '', whatsappConnectionId: '' };
    await loadConversations();
    openConversation(data.id);
  } catch (err) {
    createError.value = err.response?.data?.error || 'Erro ao criar conversa.';
  } finally {
    creating.value = false;
  }
}

function backToList() {
  cancelRecording();
  showAttach.value = false;
  activeId.value = null;
  router.replace('/conversations');
}

let searchTimer = null;
function onSearchInput() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadConversations, 300);
}

watch(() => route.params.id, (id) => {
  if (id && id !== activeId.value) openConversation(id);
});

// Persiste a escolha de departamentos do usuário
watch(() => filters.value.departmentIds, (ids) => {
  try { localStorage.setItem(deptFilterKey(), JSON.stringify(ids || [])); } catch { /* storage indisponível */ }
}, { deep: true });

onMounted(async () => {
  fetchAlertSettings();
  tickTimer = setInterval(() => { nowTick.value = Date.now(); }, 30000);
  pollTimer = setInterval(pollForNewMessages, 15000);
  presenceTimer = setInterval(pollPresence, 4000);
  await loadMeta();
  // Remove setores que não existem mais da seleção salva
  const valid = new Set(departments.value.map((d) => d.id));
  const pruned = (filters.value.departmentIds || []).filter((id) => valid.has(id));
  if (pruned.length !== (filters.value.departmentIds || []).length) {
    filters.value.departmentIds = pruned;
  }
  await loadConversations();
  if (route.params.id) openConversation(route.params.id);
});
</script>

<template>
  <div class="d-lg-flex conv-root">
    <!-- Left sidebar (Chatvia style) -->
    <div class="chat-leftsidebar me-lg-1 d-flex flex-column min-h-0 h-100" :class="{ 'd-none d-lg-block': !!activeId }" style="min-width:min(380px,100%); max-width:380px;">
      <div class="tab-content flex-grow-1 d-flex flex-column min-h-0">
        <div class="tab-pane fade show active flex-grow-1 d-flex flex-column min-h-0">
          <div class="px-4 pt-3">
            <div class="d-flex align-items-start justify-content-between mb-3">
              <h4 class="mb-0">Atendimentos</h4>
              <button class="btn btn-soft-primary btn-sm" @click="openNewConversation" title="Nova conversa">
                <i class="ri-add-line"></i>
              </button>
            </div>

            <div class="search-box chat-search-box position-relative">
              <div class="input-group mb-2 rounded-3">
                <span class="input-group-text text-muted bg-light pe-1 ps-3">
                  <i class="ri-search-line search-icon font-size-18"></i>
                </span>
                <input
                  v-model="filters.q"
                  @input="onSearchInput"
                  type="text"
                  class="form-control bg-light"
                  placeholder="Buscar conversas..."
                />
                <button type="button" class="btn btn-light border list-filter-btn" :class="{ active: showListFilters }" title="Filtros (setor e conexão)" @click="showListFilters = !showListFilters">
                  <i class="ri-filter-3-line"></i>
                  <span v-if="activeFilterCount" class="list-filter-count">{{ activeFilterCount }}</span>
                </button>
              </div>
              <div v-if="showListFilters" class="list-filter-popover">
              <label class="form-label small text-muted mb-1">Setor</label>
              <div class="dropdown" style="min-width:0;">
                <button type="button" class="btn btn-light btn-sm w-100 dropdown-toggle d-flex justify-content-between align-items-center" style="height:31px;font-size:.8203125rem;line-height:1.5;padding-top:.25rem;padding-bottom:.25rem;" data-bs-toggle="dropdown" data-bs-auto-close="outside" aria-expanded="false">
                  <span class="text-truncate">{{ departmentFilterLabel }}</span>
                </button>
                <ul class="dropdown-menu w-100 p-2" style="max-height:260px;overflow-y:auto;">
                  <li v-if="departments.length === 0"><span class="dropdown-item-text text-muted small">Nenhum setor</span></li>
                  <li v-for="d in departments" :key="d.id">
                    <label class="dropdown-item d-flex align-items-center gap-2 px-2">
                      <input type="checkbox" class="form-check-input mt-0" :value="d.id" v-model="filters.departmentIds" @change="loadConversations">
                      <span class="rounded-circle flex-shrink-0" style="width:8px;height:8px;" :style="{ backgroundColor: d.color || '#7269ef' }"></span>
                      <span class="text-truncate">{{ d.name }}</span>
                    </label>
                  </li>
                  <li v-if="filters.departmentIds.length"><hr class="dropdown-divider"></li>
                  <li v-if="filters.departmentIds.length">
                    <button type="button" class="dropdown-item text-danger" @click="clearDepartmentFilter">Limpar seleção</button>
                  </li>
                </ul>
              </div>
              <label v-if="connections.length" class="form-label small text-muted mt-2 mb-1">Conexão</label>
              <select v-if="connections.length" v-model="filters.whatsappConnectionId" @change="loadConversations" class="form-select form-select-sm bg-light">
                <option value="">Todas as conexões</option>
                <option v-for="w in connections" :key="w.id" :value="w.id">{{ w.name }}</option>
              </select>
              <div class="d-flex justify-content-between align-items-center mt-2">
                <button type="button" class="btn btn-link btn-sm text-danger px-0" :disabled="!activeFilterCount" @click="clearListFilters">Limpar filtros</button>
                <button type="button" class="btn btn-sm btn-primary" @click="showListFilters = false">Concluir</button>
              </div>
              </div>
            </div>

            <div class="conv-list-tabs" role="tablist" aria-label="Filas de atendimento">
              <button v-for="tab in LIST_TABS" :key="tab.id" type="button" class="conv-list-tab" :class="{ active: activeListTab === tab.id }" role="tab" :aria-selected="activeListTab === tab.id" @click="activeListTab = tab.id">
                <span class="tab-label">{{ tab.label }}</span><span class="tab-count" :class="{ 'tab-count-alert': tab.id === 'waiting' && tabCounts.waiting > 0 }">{{ tabCounts[tab.id] }}</span>
              </button>
            </div>
          </div>

          <div class="px-2 flex-grow-1 d-flex flex-column min-h-0">
            <h5 class="mb-3 px-3 font-size-16">Recentes</h5>

            <div class="chat-message-list px-2 flex-grow-1 overflow-y-auto min-h-0">
              <div v-if="loadingList" class="text-center py-5">
                <div class="spinner-border text-primary" role="status"><span class="visually-hidden">Carregando...</span></div>
              </div>

              <div v-else-if="displayedConversations.length === 0" class="text-center py-5 px-3">
                <div class="avatar-lg mx-auto mb-3">
                  <span class="avatar-title rounded-circle bg-light text-muted" style="width:64px;height:64px;display:inline-flex;align-items:center;justify-content:center;">
                    <i class="ri-chat-2-line font-size-24"></i>
                  </span>
                </div>
                <h6 class="text-muted">Nenhuma conversa encontrada</h6>
                <p class="text-muted small mb-0">{{ conversations.length ? 'Nenhuma conversa nesta aba. Troque de aba ou ajuste os filtros.' : 'Ajuste os filtros ou crie uma nova conversa.' }}</p>
              </div>

              <ul v-else class="list-unstyled chat-list chat-user-list mb-0">
                <li v-for="c in displayedConversations" :key="c.id" :class="{ active: activeId === c.id, 'alert-green': alertLevelFor(c, alertSettings, nowTick) === 'green', 'alert-yellow': alertLevelFor(c, alertSettings, nowTick) === 'yellow', 'alert-red': alertLevelFor(c, alertSettings, nowTick) === 'red' }">
                  <a href="#" @click.prevent="openConversation(c.id)">
                    <div class="d-flex">
                      <div class="chat-user-img online align-self-center me-3 ms-0">
                        <div class="avatar-xs">
                          <span class="avatar-title rounded-circle" :style="{ backgroundColor: (c.departmentColor || '#7269ef') + '22', color: c.departmentColor || '#7269ef' }">
                            {{ initials(c.contactName) }}
                          </span>
                        </div>
                      </div>

                      <div class="flex-grow-1 overflow-hidden">
                        <h5 class="text-truncate font-size-15 mb-1">{{ c.contactName }}<i v-if="c.chatbot" class="ri-robot-line text-success ms-1" title="Atendimento por chatbot"></i></h5>
                        <p class="chat-user-message text-truncate mb-0">{{ c.lastMessage || 'Sem mensagens' }}</p>
                        <small class="d-flex align-items-center gap-2 text-muted mt-1 min-w-0" style="font-size:11px;">
                          <span v-if="c.whatsappConnectionName || c.externalChatId" class="d-inline-flex align-items-center gap-1 text-success flex-shrink-0" :title="c.whatsappConnectionName ? 'WhatsApp • ' + c.whatsappConnectionName : 'WhatsApp'">
                            <i class="ri-whatsapp-line"></i><span v-if="c.whatsappConnectionName" class="text-truncate" style="max-width:90px;">{{ c.whatsappConnectionName }}</span>
                          </span>
                          <span v-if="c.departmentName" class="d-inline-flex align-items-center gap-1 min-w-0" :title="'Setor: ' + c.departmentName">
                            <span class="rounded-circle flex-shrink-0" style="width:7px;height:7px;" :style="{ backgroundColor: c.departmentColor || '#7269ef' }"></span>
                            <span class="text-truncate">{{ c.departmentName }}</span>
                          </span>
                          <span v-else class="fst-italic flex-shrink-0">Sem setor</span>
                          <span class="d-inline-flex align-items-center gap-1 min-w-0" :title="'Responsável: ' + (c.assigneeName || 'ninguém')">
                            <i class="ri-user-line flex-shrink-0"></i><span class="text-truncate">{{ c.assigneeName || 'Sem responsável' }}</span>
                          </span>
                        </small>
                      </div>

                      <div class="font-size-11 text-end">
                        <div class="mb-1">{{ fmtTime(c.lastMessageAt) }}</div>
                        <span v-if="c.unread > 0" class="badge rounded-pill bg-danger float-end">{{ c.unread }}</span>
                        <div v-if="alertLevelFor(c, alertSettings, nowTick)" class="mt-1">
                          <span class="badge alert-badge" :class="{ 'bg-success-subtle text-success border border-success-subtle': alertLevelFor(c, alertSettings, nowTick) === 'green', 'bg-warning-subtle text-warning border border-warning-subtle': alertLevelFor(c, alertSettings, nowTick) === 'yellow', 'bg-danger-subtle text-danger border border-danger-subtle': alertLevelFor(c, alertSettings, nowTick) === 'red' }" :title="alertLevelFor(c, alertSettings, nowTick) === 'green' ? 'Conversa nova aguardando resposta' : `Sem resposta do atendimento há ${formatWaiting(waitingMinutes(c, nowTick))}`"><i class="ri-alarm-warning-line me-1"></i>{{ alertLevelFor(c, alertSettings, nowTick) === 'green' ? 'Nova' : formatWaiting(waitingMinutes(c, nowTick)) }}</span>
                        </div>
                      </div>
                    </div>
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Right chat area (Chatvia style) -->
    <div class="user-chat w-100 overflow-hidden d-flex flex-column min-w-0 h-100" :class="{ 'd-none d-lg-flex': !activeId && !activeConversation }">
      <div class="d-lg-flex h-100 min-h-0 flex-grow-1">
        <div class="w-100 overflow-hidden position-relative d-flex flex-column h-100 min-w-0">
          <template v-if="activeConversation">
            <!-- Header -->
            <div class="p-3 border-bottom">
              <div class="row align-items-center">
                <div class="col-sm-7 col-8">
                  <div class="d-flex align-items-center">
                    <div class="d-block d-lg-none me-2 ms-0">
                      <a href="#" class="user-chat-remove text-muted font-size-16 p-2" @click.prevent="backToList">
                        <i class="ri-arrow-left-s-line"></i>
                      </a>
                    </div>
                    <div class="me-3 ms-0">
                      <div class="avatar-xs">
                        <span class="avatar-title rounded-circle bg-primary-subtle text-primary">
                          {{ initials(activeConversation.contactName) }}
                        </span>
                      </div>
                    </div>
                    <div class="flex-grow-1 overflow-hidden">
                      <h5 class="font-size-16 mb-0 text-truncate">
                        <a href="#" class="text-reset user-profile-show" @click.prevent="showProfile = !showProfile">{{ activeConversation.contactName }}</a>
                        <i class="ri-record-circle-fill font-size-10 text-success d-inline-block ms-1"></i><button type="button" class="btn btn-link p-0 text-decoration-none conv-header-id" :title="`ID: ${activeConversation.id} — clique para copiar`" @click="copyConversationId"><span class="text-muted fw-normal mx-1">|</span>#{{ shortId(activeConversation.id) }} <i :class="copiedId ? 'ri-check-line text-success' : 'ri-file-copy-line'"></i></button>
                      </h5>
                      <p class="text-muted text-truncate mb-0 conv-header-meta" :title="`Atribuído a: ${activeConversation.assigneeName || 'Não atribuído'} | Setor: ${activeConversation.departmentName || 'Sem setor'}`">Atribuído a: {{ activeConversation.assigneeName || 'Não atribuído' }} <span class="mx-1">|</span> Setor: {{ activeConversation.departmentName || 'Sem setor' }}<template v-if="alertLevelFor(activeConversation, alertSettings, nowTick)"><span class="mx-1">|</span><span class="badge alert-badge align-middle" :class="{ 'bg-success-subtle text-success border border-success-subtle': alertLevelFor(activeConversation, alertSettings, nowTick) === 'green', 'bg-warning-subtle text-warning border border-warning-subtle': alertLevelFor(activeConversation, alertSettings, nowTick) === 'yellow', 'bg-danger-subtle text-danger border border-danger-subtle': alertLevelFor(activeConversation, alertSettings, nowTick) === 'red' }" :title="alertLevelFor(activeConversation, alertSettings, nowTick) === 'green' ? 'Conversa nova aguardando resposta' : `Sem resposta do atendimento há ${formatWaiting(waitingMinutes(activeConversation, nowTick))}`"><i class="ri-alarm-warning-line me-1"></i>{{ alertLevelFor(activeConversation, alertSettings, nowTick) === 'green' ? 'Nova' : `Sem resposta há ${formatWaiting(waitingMinutes(activeConversation, nowTick))}` }}</span></template><template v-if="agentPresence"><span class="mx-1">|</span><span class="badge align-middle bg-info-subtle text-info border border-info-subtle" :title="agentPresence.state === 'recording' ? 'Outro atendente gravando áudio nesta conversa' : 'Outro atendente digitando nesta conversa'"><i class="ri-user-line me-1"></i>{{ agentPresence.userName }} {{ agentPresence.state === 'recording' ? 'gravando áudio...' : 'digitando...' }}</span></template></p>
                    </div>
                  </div>
                </div>
                <div class="col-sm-5 col-4">
                  <ul class="list-inline user-chat-nav text-end mb-0 d-flex align-items-center justify-content-end gap-1">
                    <li class="list-inline-item mb-0">
                      <button type="button" class="btn nav-btn header-icon-btn" :class="{ active: showSearch }" @click="toggleSearch" title="Pesquisar na conversa">
                        <i class="ri-search-line"></i>
                      </button>
                    </li>
                    <li class="list-inline-item mb-0">
                      <button type="button" class="btn nav-btn header-icon-btn" @click="openTransfer" title="Transferir conversa">
                        <i class="ri-exchange-line"></i>
                      </button>
                    </li>
                    <li class="list-inline-item mb-0">
                      <button type="button" class="btn btn-sm" :class="activeConversation.status === 'closed' ? 'btn-outline-secondary' : 'btn-success'" :disabled="statusBusy" @click="toggleResolved" :title="activeConversation.status === 'closed' ? 'Reabrir conversa' : 'Finalizar conversa'">
                        <i :class="activeConversation.status === 'closed' ? 'ri-arrow-go-back-line' : 'ri-check-line'" class="me-1"></i>{{ activeConversation.status === 'closed' ? 'Reabrir' : 'Finalizar' }}
                      </button>
                    </li>
                    <li class="list-inline-item mb-0 d-none d-lg-inline-block">
                      <button type="button" class="btn nav-btn header-icon-btn" @click="showProfile = !showProfile" title="Detalhes">
                        <i class="ri-user-2-line"></i>
                      </button>
                    </li>
                  </ul>
                </div>
              </div>
            </div>

            <!-- Busca na conversa -->
            <div v-if="showSearch" class="d-flex align-items-center gap-2 px-3 py-2 border-bottom bg-light">
              <i class="ri-search-line text-muted flex-shrink-0"></i>
              <input ref="searchInput" v-model="searchQuery" type="text" class="form-control form-control-sm" placeholder="Pesquisar na conversa... (Enter: próxima, Shift+Enter: anterior)" @keydown.enter.exact.prevent="stepSearch(1)" @keydown.shift.enter.exact.prevent="stepSearch(-1)" @keydown.esc="closeSearch">
              <span class="text-muted small flex-shrink-0" style="min-width:64px;text-align:center;">{{ searchQuery.trim().length >= 2 ? `${searchMatches.length ? searchIndex + 1 : 0} / ${searchMatches.length}` : '0 / 0' }}</span>
              <button type="button" class="btn btn-light border btn-sm py-0 px-1 flex-shrink-0" :disabled="!searchMatches.length" title="Anterior (Shift+Enter)" @click="stepSearch(-1)"><i class="ri-arrow-up-line"></i></button>
              <button type="button" class="btn btn-light border btn-sm py-0 px-1 flex-shrink-0" :disabled="!searchMatches.length" title="Próxima (Enter)" @click="stepSearch(1)"><i class="ri-arrow-down-line"></i></button>
              <button type="button" class="btn btn-link btn-sm text-muted p-0 flex-shrink-0" title="Fechar busca" @click="closeSearch"><i class="ri-close-line"></i></button>
            </div>

            <!-- Mensagem fixada -->
            <div v-if="pinnedMessage" class="d-flex align-items-center gap-2 px-3 px-lg-4 py-2 border-bottom bg-warning-subtle" style="font-size:13px;">
              <i class="ri-pushpin-line text-warning"></i>
              <span class="text-truncate"><strong>Fixada:</strong> {{ pinnedMessage.text }}</span>
              <button class="btn btn-link btn-sm text-muted p-0 ms-auto" title="Desafixar" @click="togglePin(pinnedMessage)"><i class="ri-close-line"></i></button>
            </div>

            <!-- Messages -->
            <div class="chat-conversation p-3 p-lg-4 flex-grow-1 overflow-y-auto min-h-0">
              <div v-if="loadingMessages" class="text-center py-5">
                <div class="spinner-border text-primary" role="status"></div>
              </div>

              <ul v-else class="list-unstyled mb-0">
                <li v-if="messages.length === 0" class="text-center py-5">
                  <p class="text-muted mb-0">Nenhuma mensagem ainda. Envie a primeira mensagem.</p>
                </li>

                <li v-for="(m, idx) in messages" :id="'msg-' + m.id" :key="m.id" :class="{ right: m.sender === 'agent', 'msg-group-start': isGroupStart(idx), 'msg-group-end': isGroupEnd(idx), 'has-reaction': !!m.reaction, 'flash-reply': flashReplyId === m.id }">
                  <div class="conversation-list">
                    <div class="chat-avatar" :class="{ 'avatar-hidden': !isGroupEnd(idx) }" :title="isGroupEnd(idx) ? senderDisplayName(m) : undefined" :aria-hidden="!isGroupEnd(idx)">
                      <span class="avatar-title rounded-circle bg-primary-subtle text-primary msg-avatar">
                        {{ initials(senderDisplayName(m)) }}
                      </span>
                    </div>
                    <div class="user-chat-content position-relative">
                      <div v-if="isGroupStart(idx) && m.sender === 'agent'" class="msg-sender-name">{{ m.senderName }}</div>
                      <div class="ctext-wrap">
                        <div class="ctext-wrap-content">
                          <!-- mensagem citada (resposta) -->
                          <div v-if="m.deleted" class="msg-deleted-label"><i class="ri-error-warning-line me-1"></i>Mensagem apagada</div>
                          <button v-if="replyQuote(m)" type="button" class="msg-quote" title="Ir para a mensagem original" @click="scrollToReplied(m)">
                            <span class="msg-quote-bar"></span>
                            <span class="msg-quote-body">
                              <span class="msg-quote-sender">{{ replyQuote(m).senderName }}</span>
                              <span class="msg-quote-text">{{ replyQuote(m).text }}</span>
                            </span>
                          </button>
                          <!-- mídia -->
                          <template v-if="isMedia(m)">
                            <a v-if="m.waType === 'image' && mediaSrc(m)" :href="mediaSrc(m)" target="_blank" rel="noopener">
                              <img :src="mediaSrc(m)" alt="Foto" class="rounded mb-2" style="max-width:300px;width:100%;height:auto;display:block;">
                            </a>
                            <video v-else-if="m.waType === 'video' && mediaSrc(m)" controls preload="metadata" :src="mediaSrc(m)" class="rounded mb-2" style="max-width:320px;width:100%;display:block;"></video>
                            <template v-else-if="(m.waType === 'audio' || m.waType === 'voice') && mediaSrc(m)">
                              <div v-if="m.waType === 'audio' && m.filename" class="voice-filename text-truncate"><i class="ri-file-music-line me-1"></i>{{ m.filename }}<span v-if="m.mediaSize" class="opacity-75 ms-1">{{ fmtSize(m.mediaSize) }}</span></div>
                              <div class="voice-player">
                                <button type="button" class="voice-play-btn" :title="audioInfo(m.id).playing ? 'Pausar' : 'Ouvir áudio'" @click="toggleAudio(m)"><i :class="audioInfo(m.id).playing ? 'ri-pause-fill' : 'ri-play-fill'"></i></button>
                                <audio hidden :ref="(el) => { setAudioRef(m.id, el); }" :src="mediaSrc(m)" preload="metadata" @loadedmetadata="onAudioMeta(m)" @timeupdate="onAudioTime(m)" @play="onAudioPlay(m)" @pause="onAudioPause(m)" @ended="onAudioEnded(m)"></audio>
                                <div class="voice-main">
                                  <div class="voice-wave" title="Clique para avançar/voltar" @click="seekAudio(m, $event)">
                                    <span v-for="(h, bi) in voiceBars(m.id)" :key="bi" class="voice-bar" :class="{ played: bi < playedBars(m) }" :style="{ height: h + 'px' }"></span>
                                  </div>
                                  <div class="voice-times"><span>{{ formatAudioTime(audioInfo(m.id).current) }}</span><span>{{ formatAudioTime(audioInfo(m.id).duration) }}</span></div>
                                </div>
                                <i :class="m.waType === 'voice' ? 'ri-mic-line' : 'ri-music-2-line'" class="voice-kind-icon"></i>
                              </div>
                            </template>
                            <div v-else-if="m.waType === 'audio' || m.waType === 'voice'" class="voice-player voice-unavailable">
                              <span class="voice-play-btn voice-play-disabled"><i :class="m.waType === 'voice' ? 'ri-mic-line' : 'ri-music-2-line'"></i></span>
                              <div class="voice-main">
                                <div class="text-truncate small">{{ m.filename || 'Áudio indisponível' }}</div>
                                <div class="voice-times"><span>indisponível</span></div>
                              </div>
                            </div>
                            <div v-else-if="m.waType === 'contacts'" class="shared-contact">
                              <span class="shared-contact-icon"><i class="ri-contacts-book-2-line"></i></span>
                              <span class="flex-grow-1 min-w-0">
                                <span class="shared-contact-name d-block">{{ contactData(m).name }}</span>
                                <span v-if="contactData(m).phone" class="d-block small opacity-75">{{ formatPhone(contactData(m).phone) }}</span>
                                <span class="d-block small opacity-75">Contato</span>
                              </span>
                            </div>
                            <a v-else-if="m.waType === 'document' && mediaSrc(m)" :href="mediaSrc(m)" target="_blank" rel="noopener" class="d-flex align-items-center gap-2 text-reset text-decoration-none mb-2">
                              <i class="ri-file-text-line font-size-24 text-primary"></i>
                              <span class="text-truncate" style="max-width:220px;">{{ m.filename || 'Documento' }}<small class="d-block text-muted">{{ fmtSize(m.mediaSize) }}</small></span>
                              <i class="ri-download-cloud-2-line ms-1"></i>
                            </a>
                            <div v-else class="text-center py-2 mb-2">
                              <i :class="mediaIcon(m)" class="font-size-28 text-muted"></i>
                              <div class="small text-muted">{{ m.filename || m.text }}</div>
                            </div>
                          </template>
                          <!-- edição inline -->
                          <template v-if="editingMessageId === m.id">
                            <textarea v-model="editingText" class="form-control form-control-sm mb-2" rows="2" @keydown.enter.exact.prevent="saveEdit(m)"></textarea>
                            <div class="d-flex gap-2 mb-1">
                              <button class="btn btn-sm btn-primary" :disabled="actionBusy" @click="saveEdit(m)">Salvar</button>
                              <button class="btn btn-sm btn-light" @click="cancelEdit">Cancelar</button>
                            </div>
                          </template>
                          <p v-else class="mb-0 msg-text">
                            <span v-if="hasCaption(m) && m.text.trim() !== 'Mensagem apagada'" class="msg-body"><template v-for="(part, pi) in messageParts(m.text)" :key="pi"><mark v-if="part.match" class="msg-mark" :class="{ active: isActiveMatch(idx) }">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template><span v-if="m.editedAt && !m.deleted" class="text-muted" style="font-size:11px;"> (editada)</span></span>
                            <span class="msg-time">
                              <i v-if="m.pinned" class="ri-pushpin-line align-middle text-warning" title="Fixada"></i>{{ fmtMsgTime(m.timestamp) }}<i v-if="m.sender === 'agent' && m.externalStatus === 'failed'" class="ri-error-warning-line align-middle text-danger ms-1" :title="'Falha no envio' + (m.sendError ? ': ' + m.sendError : '')"></i><i v-else-if="m.sender === 'agent' && ['queued', 'pending', 'scheduled'].includes(m.externalStatus)" class="ri-time-line align-middle ms-1 opacity-75" title="Enviando..."></i><i v-else-if="m.sender === 'agent' && (m.externalStatus === 'read' || m.externalStatus === 'played')" class="ri-check-double-line align-middle text-info ms-1" title="Lida"></i><i v-else-if="m.sender === 'agent' && m.externalStatus === 'delivered'" class="ri-check-double-line align-middle ms-1 opacity-75" title="Entregue"></i><i v-else-if="m.sender === 'agent' && m.externalStatus === 'sent'" class="ri-check-line align-middle ms-1" title="Enviada"></i>
                            </span>
                            <button v-if="m.sender === 'agent' && m.externalStatus === 'failed' && !m.deleted" type="button" class="msg-retry" :disabled="resendingId === m.id" :title="m.sendError || 'Falha no envio — clique para reenviar'" @click="resendMessage(m)"><span v-if="resendingId === m.id" class="spinner-border spinner-border-sm me-1" role="status"></span><i v-else class="ri-refresh-line me-1"></i>{{ resendingId === m.id ? 'Reenviando...' : 'Reenviar' }}</button>
                          </p>
                        </div>
                      </div>
                      <button v-if="m.reaction" type="button" class="msg-reaction" :title="`Reação: ${m.reaction} — clique para remover`" @click="reactToMessage(m, m.reaction)">{{ m.reaction }}</button>
                      <!-- ações na mensagem -->
                      <div v-if="editingMessageId !== m.id" class="msg-actions" :class="{ show: openReactionId === m.id }">
                        <button v-if="!m.deleted" type="button" class="btn btn-sm btn-light border py-0 px-1 msg-react-btn" title="Reagir" @click="toggleReactionPicker(m, $event)"><i class="ri-emotion-happy-line"></i></button>
                        <button type="button" class="btn btn-sm btn-light border py-0 px-1" title="Responder" @click="replyToMessage(m)"><i class="ri-reply-line"></i></button>
                        <button type="button" class="btn btn-sm btn-light border py-0 px-1" :title="m.pinned ? 'Desafixar' : 'Fixar por 7 dias'" @click="togglePin(m)"><i class="ri-pushpin-line"></i></button>
                        <button v-if="!m.deleted && m.sender === 'agent' && m.waType !== 'contacts'" type="button" class="btn btn-sm btn-light border py-0 px-1" title="Editar mensagem" @click="startEdit(m)"><i class="ri-pencil-line"></i></button>
                        <button v-if="!m.deleted && m.sender === 'agent'" type="button" class="btn btn-sm btn-light border py-0 px-1 text-danger" title="Apagar para todos" @click="deleteMsg(m)"><i class="ri-delete-bin-line"></i></button>
                        <div v-if="openReactionId === m.id" class="msg-reaction-picker" @click.stop>
                          <button v-for="emoji in REACTION_OPTIONS" :key="emoji" type="button" class="msg-reaction-opt" :class="{ current: m.reaction === emoji }" :title="m.reaction === emoji ? 'Remover reação' : 'Reagir com ' + emoji" @click="reactToMessage(m, emoji)">{{ emoji }}</button>
                        </div>
                      </div>
                    </div>
                  </div>
                </li>
                <li v-if="contactPresence" class="presence-li">
                  <div class="conversation-list">
                    <div class="chat-avatar">
                      <span class="avatar-title rounded-circle bg-primary-subtle text-primary msg-avatar">{{ initials(activeConversation?.contactName) }}</span>
                    </div>
                    <div class="user-chat-content position-relative">
                      <div class="ctext-wrap">
                        <div class="ctext-wrap-content presence-bubble">
                          <span v-if="contactPresence === 'typing'" class="typing-dots" title="Contato digitando..."><span></span><span></span><span></span></span>
                          <span v-else class="presence-recording" title="Contato gravando áudio"><i class="ri-mic-line me-1"></i>gravando áudio...</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </li>
                <li><div ref="messagesEnd"></div></li>
              </ul>
            </div>

            <!-- Input -->
            <div v-if="sendError" class="alert alert-warning py-2 mb-0 rounded-0">{{ sendError }}</div>
            <div class="chat-input-section p-3 p-lg-4 border-top mb-0">
              <input ref="fileInput" type="file" class="d-none" :accept="fileAccept" @change="onFilePicked">

              <!-- Menu de anexos (clips) -->
              <div v-if="showAttach" class="attach-backdrop" @click="showAttach = false"></div>
              <div v-if="showAttach" class="attach-panel card shadow-sm">
                <button type="button" class="attach-item" @click="chooseAttach('image')">
                  <span class="attach-icon" style="background:#8b5cf6;"><i class="ri-image-line"></i></span>
                  <small>Foto</small>
                </button>
                <button type="button" class="attach-item" @click="chooseAttach('video')">
                  <span class="attach-icon" style="background:#ec4899;"><i class="ri-video-line"></i></span>
                  <small>Vídeo</small>
                </button>
                <button type="button" class="attach-item" @click="chooseAttach('file')">
                  <span class="attach-icon" style="background:#3b82f6;"><i class="ri-file-line"></i></span>
                  <small>Documento</small>
                </button>
                <button type="button" class="attach-item" @click="chooseAttach('contact')">
                  <span class="attach-icon" style="background:#22c55e;"><i class="ri-contacts-book-2-line"></i></span>
                  <small>Contato</small>
                </button>
              </div>

              <!-- Gravando áudio -->
              <div v-if="isRecording" class="d-flex align-items-center gap-3 border rounded-pill px-3 py-2 bg-light">
                <button type="button" class="btn btn-link text-danger p-1" title="Descartar gravação" @click="cancelRecording"><i class="ri-delete-bin-line font-size-18"></i></button>
                <span class="rec-dot"></span>
                <span class="fw-semibold">{{ fmtDuration(recordingSeconds) }}</span>
                <span class="text-muted flex-grow-1 text-truncate">Gravando… fale agora</span>
                <button type="button" class="btn btn-success btn-sm rounded-circle p-2" title="Parar e revisar" @click="stopRecording"><i class="ri-check-line"></i></button>
              </div>

              <!-- Preview do anexo -->
              <div v-else-if="pendingMedia && pendingMedia.base64" class="d-flex align-items-center gap-3 border rounded p-2 mb-3 bg-light">
                <img v-if="pendingMedia.type === 'image'" :src="pendingMedia.previewUrl" alt="" style="width:56px;height:56px;object-fit:cover;" class="rounded">
                <video v-else-if="pendingMedia.type === 'video'" :src="pendingMedia.previewUrl" style="width:80px;height:56px;object-fit:cover;" class="rounded"></video>
                <audio v-else-if="pendingMedia.recorded" controls :src="pendingMedia.previewUrl" style="max-width:260px;"></audio>
                <i v-else :class="pendingMedia.type === 'voice' ? 'ri-mic-line' : pendingMedia.type === 'audio' ? 'ri-music-2-line' : 'ri-file-text-line'" class="font-size-24 text-primary"></i>
                <div class="flex-grow-1 text-truncate">
                  <div class="text-truncate font-size-13">{{ pendingMedia.filename }}</div>
                  <small class="text-muted">{{ fmtSize(pendingMedia.size) }} • {{ pendingMedia.recorded ? ('voz • ' + fmtDuration(pendingMedia.duration || 0)) : pendingMedia.type }}</small>
                </div>
                <button type="button" class="btn btn-link text-danger p-1" @click="removePendingMedia" title="Remover anexo"><i class="ri-close-line"></i></button>
              </div>

              <!-- Preview do contato compartilhado -->
              <div v-else-if="pendingContact" class="d-flex align-items-center gap-3 border rounded p-2 mb-3 bg-light">
                <span class="avatar-title rounded-circle bg-success-subtle text-success" style="width:40px;height:40px;display:inline-flex;align-items:center;justify-content:center;font-size:18px;"><i class="ri-contacts-book-2-line"></i></span>
                <div class="flex-grow-1 min-w-0">
                  <div class="text-truncate fw-semibold font-size-13">{{ pendingContact.name }}</div>
                  <small class="text-muted">{{ formatPhone(pendingContact.phone) }} • Contato</small>
                </div>
                <button type="button" class="btn btn-link text-danger p-1" @click="removePendingContact" title="Remover contato"><i class="ri-close-line"></i></button>
              </div>

              <!-- Preview da mensagem sendo respondida -->
              <div v-if="pendingReply && !isRecording" class="msg-reply-preview mb-2">
                <span class="msg-quote-bar"></span>
                <span class="flex-grow-1 min-w-0">
                  <span class="reply-preview-sender d-block">{{ pendingReply.senderName }}</span>
                  <span class="reply-preview-text d-block">{{ pendingReply.text }}</span>
                </span>
                <button type="button" class="btn btn-link btn-sm text-muted p-0 flex-shrink-0 align-self-start" title="Cancelar resposta" @click="cancelReply"><i class="ri-close-line"></i></button>
              </div>

              <!-- Composer -->
              <form v-if="!isRecording" class="row g-0 align-items-center" @submit.prevent="sendMessage">
                <div class="col-auto d-flex align-items-center">
                  <button type="button" class="btn btn-light border rounded-circle p-2 me-2" :class="{ active: showAttach }" title="Anexar (foto, vídeo, documento, contato)" @click="toggleAttach">
                    <i class="ri-attachment-2 font-size-18"></i>
                  </button>
                  <button type="button" class="btn btn-light border rounded-circle p-2 me-2" title="Gravar áudio" @click="startRecording">
                    <i class="ri-mic-line font-size-18"></i>
                  </button>
                </div>
                <div class="col">
                  <input ref="composerInput" v-model="newMessage" type="text" class="form-control form-control-lg bg-light border-light" :placeholder="pendingMedia && pendingMedia.base64 ? 'Legenda (opcional)...' : 'Digite uma mensagem...'" @input="onComposerInput">
                </div>
                <div class="col-auto">
                  <div class="chat-input-links ms-md-2 me-md-0">
                    <ul class="list-inline mb-0">
                      <li class="list-inline-item">
                        <button type="submit" class="btn btn-primary font-size-16 btn-lg chat-send waves-effect waves-light" :disabled="sending || (!newMessage.trim() && !(pendingMedia && pendingMedia.base64) && !pendingContact)">
                          <i class="ri-send-plane-2-fill"></i>
                        </button>
                      </li>
                    </ul>
                  </div>
                </div>
              </form>
            </div>
          </template>

          <!-- Empty state -->
          <div v-else class="d-flex align-items-center justify-content-center h-100" style="min-height:60vh;">
            <div class="text-center">
              <div class="avatar-xl mx-auto mb-4">
                <span class="avatar-title rounded-circle bg-primary-subtle text-primary" style="width:96px;height:96px;display:inline-flex;align-items:center;justify-content:center;">
                  <i class="ri-message-3-line" style="font-size:42px;"></i>
                </span>
              </div>
              <h4>Selecione uma conversa</h4>
              <p class="text-muted mb-0">Escolha um atendimento na lista para ver o histórico e responder.</p>
            </div>
          </div>
        </div>

        <!-- Profile sidebar (Chatvia-like) -->
        <div v-if="showProfile && activeConversation" class="user-profile-sidebar" style="display:block;">
          <div class="px-3 pt-1">
            <div class="user-chat-nav text-end">
              <button type="button" class="btn nav-btn" @click="showProfile = false">
                <i class="ri-close-line"></i>
              </button>
            </div>
          </div>

          <div class="text-center px-3 pt-1 pb-2">
            <div class="position-relative d-inline-block">
              <img v-if="activeConversation.contactAvatarUrl && !avatarBroken" :src="activeConversation.contactAvatarUrl" :alt="activeConversation.contactName" class="customer-photo" title="Foto do cliente no WhatsApp" @error="onAvatarError">
              <span v-else class="avatar-title rounded-circle bg-primary-subtle text-primary panel-avatar-initials" :title="refreshingAvatar ? 'Buscando foto no WhatsApp...' : 'Foto do WhatsApp não disponível'">
                <span v-if="refreshingAvatar" class="spinner-border spinner-border-sm" role="status"></span><template v-else>{{ initials(activeConversation.contactName) }}</template>
              </span>
            </div>
            <input v-model="nameDraft" type="text" class="form-control panel-text-input panel-name-input mt-3" placeholder="Nome do cliente" maxlength="120" title="Nome do cliente — salva ao sair do campo ou pressionar Enter" :disabled="customerBusy" @change="saveName" @keydown.enter.exact.prevent="saveName">
            <div class="d-flex align-items-center justify-content-center gap-1 text-muted mt-1">
              <i class="ri-phone-line flex-shrink-0"></i>
              <input :value="phoneDraft" type="tel" class="form-control form-control-sm panel-text-input panel-phone-input" placeholder="11 98888-1001" title="Telefone — use DDD + número; salva ao sair do campo ou pressionar Enter" :disabled="customerBusy" @input="onPhoneInput" @change="savePhone" @keydown.enter.exact.prevent="savePhone">
            </div>
            <input v-model="emailDraft" type="email" class="form-control form-control-sm panel-text-input" placeholder="Adicionar e-mail" title="E-mail do cliente — salva ao sair do campo ou pressionar Enter" :disabled="customerBusy" @change="saveEmail" @keydown.enter.exact.prevent="saveEmail">
            <p class="text-truncate mt-2 mb-0">
              <span class="badge" :class="statusBadge(activeConversation.status)">{{ statusLabel(activeConversation.status) }}</span>
            </p>
            <div v-if="panelError" class="alert alert-danger py-1 px-2 small mt-2 mb-0 text-start">{{ panelError }}</div>
          </div>

          <hr class="my-0">

          <div class="p-3 border-bottom">
            <h6 class="panel-section-title"><i class="ri-price-tag-3-line me-1"></i>Tags do cliente</h6>
            <div class="d-flex flex-wrap gap-1 mb-2">
              <span
                v-for="tag in currentTags"
                :key="tag"
                class="tag-chip"
                :style="{ backgroundColor: tagColor(tag) + '1f', color: tagColor(tag), border: '1px solid ' + tagColor(tag) + '40' }"
              >
                <span class="tag-dot" :style="{ backgroundColor: tagColor(tag) }"></span>
                {{ tag }}
                <button type="button" title="Remover tag" :disabled="customerBusy" @click="removeTag(tag)"><i class="ri-close-line"></i></button>
              </span>
              <span v-if="!currentTags.length" class="text-muted small fst-italic">Nenhuma tag.</span>
            </div>
            <div class="input-group input-group-sm">
              <input v-model="tagDraft" type="text" class="form-control" placeholder="Nova tag..." maxlength="40" :disabled="customerBusy" @keydown.enter.exact.prevent="addTag()">
              <button type="button" class="btn btn-primary" :disabled="customerBusy || !tagDraft.trim()" @click="addTag()">Adicionar</button>
            </div>
            <div v-if="tagSuggestions.length" class="mt-2">
              <div class="text-muted small mb-1">Sugestões do catálogo:</div>
              <div class="d-flex flex-wrap gap-1">
                <button
                  v-for="t in tagSuggestions"
                  :key="t.id"
                  type="button"
                  class="btn btn-sm tag-suggestion"
                  :style="{ borderColor: t.color + '55', color: t.color, backgroundColor: t.color + '10' }"
                  :disabled="customerBusy"
                  @click="addTag(t.name)"
                >
                  <span class="tag-dot" :style="{ backgroundColor: t.color }"></span>{{ t.name }}
                </button>
              </div>
            </div>
            <div v-else-if="!catalogTags.length" class="mt-2">
              <small class="text-muted">Dica: cadastre tags em <span class="fw-semibold">Recursos &gt; Tags</span> para padronizar.</small>
            </div>
          </div>

          <div class="p-3 border-bottom">
            <h6 class="panel-section-title mb-1"><i class="ri-file-text-line me-1"></i>Comentário interno</h6>
            <p class="text-muted small mb-2">Sobre o cliente — aparece em todas as conversas dele.</p>
            <textarea v-model="noteDraft" class="form-control form-control-sm panel-note" rows="4" maxlength="2000" placeholder="Ex.: Cliente prefere contato à tarde; já reclamou de atraso na entrega..." :disabled="customerBusy"></textarea>
            <div class="d-flex align-items-center gap-2 mt-2">
              <button type="button" class="btn btn-sm btn-primary" :disabled="customerBusy || noteDraft.trim() === (activeConversation.customerNote || '')" @click="saveNote">
                <span v-if="customerBusy" class="spinner-border spinner-border-sm me-1" role="status"></span>Salvar comentário
              </button>
              <span v-if="panelSaved" class="text-success small"><i class="ri-check-line me-1"></i>Salvo</span>
            </div>
          </div>

          <div class="p-3 border-bottom">
            <h6 class="panel-section-title"><i class="ri-time-line me-1"></i>Últimas conversas</h6>
            <div v-if="loadingHistory" class="text-center py-2"><span class="spinner-border spinner-border-sm text-primary" role="status"></span></div>
            <p v-else-if="!customerConversations.length" class="text-muted small fst-italic mb-0">Nenhuma outra conversa deste cliente.</p>
            <template v-else>
              <div v-for="c in customerConversations" :key="c.id" class="border rounded p-2 mb-2" :class="c.id === activeConversation.id ? 'border-primary bg-light' : ''">
                <button v-if="c.id !== activeConversation.id" type="button" class="btn btn-link p-0 text-reset text-decoration-none text-start w-100" :title="`Abrir conversa de ${fmtDate(c.createdAt)}`" @click="openConversation(c.id)">
                  <span class="d-flex align-items-center justify-content-between gap-2">
                    <span class="badge" :class="statusBadge(c.status)">{{ statusLabel(c.status) }}</span>
                    <small class="text-muted">{{ fmtTime(c.lastMessageAt || c.createdAt) }}</small>
                  </span>
                  <span class="d-block text-truncate small mt-1">{{ c.lastMessage || 'Sem mensagens' }}</span>
                  <span class="d-block text-truncate small text-muted">{{ c.departmentName || 'Sem setor' }}<template v-if="c.assigneeName"> · {{ c.assigneeName }}</template></span>
                </button>
                <template v-else>
                  <span class="d-flex align-items-center justify-content-between gap-2">
                    <span class="badge" :class="statusBadge(c.status)">{{ statusLabel(c.status) }}</span>
                    <small class="text-muted">{{ fmtTime(c.lastMessageAt || c.createdAt) }} · atual</small>
                  </span>
                  <span class="d-block text-truncate small mt-1">{{ c.lastMessage || 'Sem mensagens' }}</span>
                  <span class="d-block text-truncate small text-muted">{{ c.departmentName || 'Sem setor' }}<template v-if="c.assigneeName"> · {{ c.assigneeName }}</template></span>
                </template>
              </div>
            </template>
          </div>

          <div class="p-3">
            <h6 class="panel-section-title"><i class="ri-robot-line me-1"></i>Automação</h6>
            <div class="form-check form-switch d-flex justify-content-between align-items-center ps-0 mb-0">
              <label class="form-check-label" for="chatbotToggle">Atendimento por chatbot</label>
              <input class="form-check-input flex-shrink-0" type="checkbox" role="switch" id="chatbotToggle" :checked="activeConversation.chatbot" @change="patchConversation({ chatbot: $event.target.checked })">
            </div>
            <p class="form-text mt-1 mb-0">Marca esta conversa para aparecer na aba Chatbot da lista.</p>
          </div>

        </div>
      </div>
    </div>

    <!-- Share contact modal -->
    <div v-if="showContactPicker" class="modal fade show" tabindex="-1" style="display:block; background:rgba(0,0,0,.4);">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title"><i class="ri-contacts-book-2-line me-2 text-success"></i>Compartilhar contato</h5>
            <button type="button" class="btn-close" @click="showContactPicker = false"></button>
          </div>
          <div class="modal-body">
            <div v-if="contactError" class="alert alert-danger py-2">{{ contactError }}</div>
            <div class="input-group mb-3">
              <span class="input-group-text text-muted"><i class="ri-search-line"></i></span>
              <input v-model="shareContactSearch" type="text" class="form-control" placeholder="Buscar pelo nome ou telefone...">
            </div>
            <div style="max-height:280px;overflow-y:auto;">
              <p v-if="contactsLoading" class="text-muted small mb-0"><span class="spinner-border spinner-border-sm me-1" role="status"></span>Carregando contatos...</p>
              <p v-else-if="!shareContactOptions.length" class="text-muted small mb-0">Nenhum contato encontrado. Adicione manualmente abaixo.</p>
              <p v-else-if="!filteredContacts.length" class="text-muted small mb-0">Nenhum contato encontrado para a busca.</p>
              <ul v-else class="list-group list-group-flush">
                <li v-for="c in filteredContacts" :key="phoneDigits(c.phone)" class="list-group-item px-1 py-1 border-0">
                  <button type="button" class="btn btn-light w-100 text-start d-flex align-items-center gap-2" @click="pickContact(c)">
                    <span class="avatar-title rounded-circle bg-success-subtle text-success flex-shrink-0" style="width:36px;height:36px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;">{{ initials(c.name) }}</span>
                    <span class="min-w-0">
                      <span class="d-block text-truncate fw-semibold">{{ c.name }}</span>
                      <span class="d-block small text-muted">{{ formatPhone(c.phone) }}</span>
                    </span>
                  </button>
                </li>
              </ul>
            </div>
            <hr>
            <h6 class="small text-uppercase text-muted fw-semibold mb-2">Adicionar manualmente</h6>
            <div class="mb-2">
              <input v-model="manualContact.name" type="text" class="form-control" placeholder="Nome do contato" maxlength="120" @keydown.enter.exact.prevent="useManualContact">
            </div>
            <div class="input-group">
              <input :value="manualContact.phone" type="tel" class="form-control" placeholder="11 98888-1001" @input="onManualPhoneInput" @keydown.enter.exact.prevent="useManualContact">
              <button type="button" class="btn btn-primary" :disabled="!manualContact.name.trim() || phoneDigits(manualContact.phone).length < 10" @click="useManualContact">Usar este contato</button>
            </div>
            <p class="form-text mt-2">Telefone com DDD; se não tiver o DDI (55), ele é completado automaticamente no envio pelo WhatsApp.</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-link" @click="showContactPicker = false">Cancelar</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Transfer conversation modal -->
    <div v-if="showTransfer && activeConversation" class="modal fade show" tabindex="-1" style="display:block; background:rgba(0,0,0,.4);">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">Transferir conversa</h5>
            <button type="button" class="btn-close" :disabled="transferBusy" @click="showTransfer = false"></button>
          </div>
          <div class="modal-body">
            <p class="text-muted mb-3">De <strong class="text-body">{{ activeConversation.contactName }}</strong> <span class="small">(Setor: {{ activeConversation.departmentName || 'Sem setor' }} · Responsável: {{ activeConversation.assigneeName || 'Não atribuído' }} · Status: {{ statusLabel(activeConversation.status) }})</span></p>
            <div v-if="transferError" class="alert alert-danger py-2">{{ transferError }}</div>
            <label class="form-label">Transferir para</label>
            <div class="d-flex gap-2 mb-3">
              <button type="button" class="btn flex-fill" :class="transfer.type === 'department' ? 'btn-primary' : 'btn-light border'" :disabled="transferBusy" @click="transfer.type = 'department'"><i class="ri-building-line me-1"></i>Setor</button>
              <button type="button" class="btn flex-fill" :class="transfer.type === 'user' ? 'btn-primary' : 'btn-light border'" :disabled="transferBusy" @click="transfer.type = 'user'"><i class="ri-user-line me-1"></i>Usuário</button>
            </div>
            <select v-if="transfer.type === 'department'" v-model="transfer.departmentId" class="form-select" :disabled="transferBusy">
              <option value="" disabled>Selecione o setor</option>
              <option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }}{{ activeConversation.departmentId === d.id ? ' (atual)' : '' }}</option>
            </select>
            <select v-else v-model="transfer.assignedTo" class="form-select" :disabled="transferBusy">
              <option value="" disabled>Selecione o usuário</option>
              <option v-for="u in agents" :key="u.id" :value="u.id">{{ u.name }}{{ activeConversation.assignedTo === u.id ? ' (atual)' : '' }}</option>
            </select>
            <p v-if="isSameTransferTarget" class="form-text text-warning mt-2">A conversa já está com este destino.</p>
            <p v-else class="form-text mt-2">{{ transfer.type === 'department' ? 'Ao transferir para um setor, o responsável atual é removido e a conversa entra na fila daquele setor.' : 'O usuário selecionado passa a ser o responsável; o setor atual é mantido.' }}</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-link" :disabled="transferBusy" @click="showTransfer = false">Cancelar</button>
            <button type="button" class="btn btn-primary" :disabled="transferBusy || !transferTargetId || isSameTransferTarget" @click="confirmTransfer">
              <span v-if="transferBusy" class="spinner-border spinner-border-sm me-1" role="status"></span>Transferir
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- New conversation modal (Bootstrap) -->
    <div v-if="showNew" class="modal fade show" tabindex="-1" style="display:block; background:rgba(0,0,0,.4);">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">Nova conversa</h5>
            <button type="button" class="btn-close" @click="showNew = false"></button>
          </div>
          <div class="modal-body">
            <div v-if="createError" class="alert alert-danger py-2">{{ createError }}</div>

            <div class="mb-3 position-relative">
              <label class="form-label">Buscar cliente</label>
              <div class="input-group">
                <span class="input-group-text bg-white"><i class="ri-search-line"></i></span>
                <input
                  v-model="contactSearch"
                  type="text"
                  class="form-control"
                  placeholder="Buscar por nome, telefone ou e-mail"
                  :disabled="!!selectedExistingContact"
                  autocomplete="off"
                  @focus="showContactSuggestions = !selectedExistingContact"
                  @input="onContactSearchInput"
                  @blur="hideContactSuggestions"
                >
                <button v-if="selectedExistingContact || contactSearch" type="button" class="btn btn-light" @mousedown.prevent @click="clearSelectedContact" title="Limpar">
                  <i class="ri-close-line"></i>
                </button>
              </div>

              <div
                v-if="showContactSuggestions && !selectedExistingContact && (contactsLoading || filteredContactOptions.length)"
                class="list-group position-absolute w-100 shadow-sm"
                style="z-index: 20; max-height: 220px; overflow:auto;"
              >
                <div v-if="contactsLoading" class="list-group-item text-muted small">
                  <span class="spinner-border spinner-border-sm me-1"></span>Carregando contatos...
                </div>
                <button
                  v-for="c in filteredContactOptions"
                  :key="c.phone"
                  type="button"
                  class="list-group-item list-group-item-action py-2"
                  @mousedown.prevent="selectExistingContact(c)"
                >
                  <div class="fw-medium text-truncate">{{ c.name || 'Sem nome' }}</div>
                  <small class="text-muted">{{ c.phone }}<span v-if="c.email"> · {{ c.email }}</span></small>
                </button>
              </div>
            </div>

            <div v-if="selectedExistingContact" class="alert alert-soft-primary border d-flex align-items-center justify-content-between gap-2 py-2 mb-3">
              <div class="min-width-0">
                <div class="fw-semibold text-truncate">{{ selectedExistingContact.name || 'Sem nome' }}</div>
                <small class="text-muted">{{ selectedExistingContact.phone }}</small>
              </div>
              <button type="button" class="btn btn-sm btn-link p-0" @click="clearSelectedContact">Trocar</button>
            </div>

            <div v-else-if="contactSearch.trim() && !contactsLoading && !filteredContactOptions.length" class="border rounded p-3 bg-light mb-3">
              <div class="small text-muted mb-2">Contato não encontrado. Informe os dados para cadastrar:</div>
              <div class="mb-2">
                <input v-model="newConv.contactName" type="text" class="form-control form-control-sm" placeholder="Nome do contato">
              </div>
              <div>
                <input v-model="newConv.contactPhone" type="text" class="form-control form-control-sm" placeholder="Telefone (WhatsApp)">
              </div>
            </div>

            <div class="mb-3">
              <label class="form-label">Setor</label>
              <select v-model="newConv.departmentId" class="form-select">
                <option value="">Selecione (opcional)</option>
                <option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }}</option>
              </select>
            </div>
            <div class="mb-0" v-if="connections.length">
              <label class="form-label">Conexão WhatsApp</label>
              <select v-model="newConv.whatsappConnectionId" class="form-select">
                <option value="">Automática (padrão/departamento)</option>
                <option v-for="w in connections" :key="w.id" :value="w.id">{{ w.name }}{{ w.phone ? ' · +' + w.phone : '' }}</option>
              </select>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-link" @click="showNew = false">Cancelar</button>
            <button type="button" class="btn btn-primary" :disabled="creating" @click="createConversation">
              <span v-if="creating" class="spinner-border spinner-border-sm me-1"></span>
              Criar conversa
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
