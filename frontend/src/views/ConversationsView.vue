<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import api from '../services/api';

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
const showNew = ref(false);
const newConv = ref({ contactName: '', contactPhone: '', departmentId: '', whatsappConnectionId: '' });
const creating = ref(false);
const createError = ref('');
const showProfile = ref(false);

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
function isMedia(m) {
  return ['image', 'video', 'video_note', 'audio', 'voice', 'document', 'sticker'].includes(m.waType);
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
  return { image: 'ri-image-line', video: 'ri-video-line', video_note: 'ri-video-line', audio: 'ri-music-2-line', voice: 'ri-mic-line', document: 'ri-file-text-line', sticker: 'ri-sticker-line' }[m.waType] || 'ri-file-line';
}
const pinnedMessage = computed(() => messages.value.find((m) => m.pinned && !m.deleted) || null);

function initials(name) {
  return (name || '?').split(' ').filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
}

async function loadConversations() {
  loadingList.value = true;
  try {
    const params = {};
    if (filters.value.q) params.q = filters.value.q;
    if (filters.value.status) params.status = filters.value.status;
    if (filters.value.departmentIds?.length) params.departmentIds = filters.value.departmentIds.join(',');
    if (filters.value.whatsappConnectionId) params.whatsappConnectionId = filters.value.whatsappConnectionId;
    const { data } = await api.get('/conversations', { params });
    conversations.value = data;
  } finally {
    loadingList.value = false;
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
  pickFile(kind);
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
  recordingSeconds.value = 0;
  recordingTimer = setInterval(() => { recordingSeconds.value += 1; }, 1000);
}
function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  else { stopStreamTracks(); isRecording.value = false; }
}
function cancelRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    mediaRecorder.onstop = null;
    mediaRecorder.stop();
  }
  recordingChunks = [];
  stopStreamTracks();
  isRecording.value = false;
  recordingSeconds.value = 0;
}
onBeforeUnmount(() => { cancelRecording(); });

function scrollBottom() {
  if (messagesEnd.value) messagesEnd.value.scrollIntoView({ behavior: 'smooth' });
}

async function sendMessage() {
  const text = newMessage.value.trim();
  const media = pendingMedia.value && pendingMedia.value.base64 ? pendingMedia.value : null;
  if ((!text && !media) || !activeId.value || sending.value) return;
  sending.value = true;
  try {
    sendError.value = '';
    const payload = media
      ? { text: text || undefined, type: media.type, base64: media.base64, filename: media.filename, mimeType: media.mimeType }
      : { text };
    const { data } = await api.post(`/conversations/${activeId.value}/messages`, payload);
    messages.value.push(data);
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
    }
    conversations.value.sort((a, b) => new Date(b.lastMessageAt || b.createdAt) - new Date(a.lastMessageAt || a.createdAt));
    await nextTick();
    scrollBottom();
  } finally {
    sending.value = false;
  }
}

function startEdit(m) {
  editingMessageId.value = m.id;
  // Mídia sem legenda guarda placeholder ([Foto], [Vídeo]...): começa vazio.
  editingText.value = isMedia(m) && /^\[.*\]$/.test(m.text || '') ? '' : (m.text || '');
}
function cancelEdit() { editingMessageId.value = null; editingText.value = ''; }
async function saveEdit(m) {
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
  if (!activeId.value) return;
  const { data } = await api.patch(`/conversations/${activeId.value}`, patch);
  const idx = conversations.value.findIndex((c) => c.id === activeId.value);
  if (idx !== -1) conversations.value[idx] = data;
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
    <div class="chat-leftsidebar me-lg-1 d-flex flex-column min-h-0 h-100" :class="{ 'd-none d-lg-block': !!activeId }" style="min-width:340px; max-width:340px;">
      <div class="tab-content flex-grow-1 d-flex flex-column min-h-0">
        <div class="tab-pane fade show active flex-grow-1 d-flex flex-column min-h-0">
          <div class="px-4 pt-4">
            <div class="d-flex align-items-start justify-content-between mb-3">
              <h4 class="mb-0">Atendimentos</h4>
              <button class="btn btn-soft-primary btn-sm" @click="showNew = true" title="Nova conversa">
                <i class="ri-add-line"></i>
              </button>
            </div>

            <div class="search-box chat-search-box">
              <div class="input-group mb-3 rounded-3">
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
              </div>
            </div>

            <div class="d-flex gap-2 mb-2">
              <select v-model="filters.status" @change="loadConversations" class="form-select form-select-sm bg-light">
                <option value="">Status</option>
                <option value="open">Abertos</option>
                <option value="pending">Pendentes</option>
                <option value="closed">Fechados</option>
              </select>
              <div class="dropdown flex-grow-1" style="min-width:0;">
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
              <select v-if="connections.length" v-model="filters.whatsappConnectionId" @change="loadConversations" class="form-select form-select-sm bg-light">
                <option value="">Conexão</option>
                <option v-for="w in connections" :key="w.id" :value="w.id">{{ w.name }}</option>
              </select>
            </div>
          </div>

          <div class="px-2 flex-grow-1 d-flex flex-column min-h-0">
            <h5 class="mb-3 px-3 font-size-16">Recentes</h5>

            <div class="chat-message-list px-2 flex-grow-1 overflow-y-auto min-h-0">
              <div v-if="loadingList" class="text-center py-5">
                <div class="spinner-border text-primary" role="status"><span class="visually-hidden">Carregando...</span></div>
              </div>

              <div v-else-if="conversations.length === 0" class="text-center py-5 px-3">
                <div class="avatar-lg mx-auto mb-3">
                  <span class="avatar-title rounded-circle bg-light text-muted" style="width:64px;height:64px;display:inline-flex;align-items:center;justify-content:center;">
                    <i class="ri-chat-2-line font-size-24"></i>
                  </span>
                </div>
                <h6 class="text-muted">Nenhuma conversa encontrada</h6>
                <p class="text-muted small mb-0">Ajuste os filtros ou crie uma nova conversa.</p>
              </div>

              <ul v-else class="list-unstyled chat-list chat-user-list mb-0">
                <li v-for="c in conversations" :key="c.id" :class="{ active: activeId === c.id }">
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
                        <h5 class="text-truncate font-size-15 mb-1">{{ c.contactName }}</h5>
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
            <div class="p-3 p-lg-4 border-bottom">
              <div class="row align-items-center">
                <div class="col-sm-4 col-8">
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
                        <i class="ri-record-circle-fill font-size-10 text-success d-inline-block ms-1"></i>
                      </h5>
                      <p class="text-muted text-truncate mb-0">{{ statusLabel(activeConversation.status) }}</p>
                    </div>
                  </div>
                </div>
                <div class="col-sm-8 col-4">
                  <ul class="list-inline user-chat-nav text-end mb-0">
                    <li v-if="connections.length" class="list-inline-item d-none d-md-inline-block">
                      <select class="form-select form-select-sm" style="min-width:140px;display:inline-block;width:auto;" :value="activeConversation.whatsappConnectionId || ''" @change="patchConversation({ whatsappConnectionId: $event.target.value || null })" title="Conexão WhatsApp">
                        <option value="">Conexão…</option>
                        <option v-for="w in connections" :key="w.id" :value="w.id">{{ w.name }}</option>
                      </select>
                    </li>
                    <li class="list-inline-item d-none d-md-inline-block">
                      <select class="form-select form-select-sm" style="min-width:150px;display:inline-block;width:auto;" :value="activeConversation.departmentId || ''" @change="patchConversation({ departmentId: $event.target.value || null })">
                        <option value="">Sem departamento</option>
                        <option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }}</option>
                      </select>
                    </li>
                    <li class="list-inline-item d-none d-md-inline-block">
                      <select class="form-select form-select-sm" style="min-width:150px;display:inline-block;width:auto;" :value="activeConversation.assignedTo || ''" @change="patchConversation({ assignedTo: $event.target.value || null })">
                        <option value="">Não atribuído</option>
                        <option v-for="u in agents" :key="u.id" :value="u.id">{{ u.name }}</option>
                      </select>
                    </li>
                    <li class="list-inline-item">
                      <select class="form-select form-select-sm" style="min-width:130px;display:inline-block;width:auto;" :value="activeConversation.status" @change="patchConversation({ status: $event.target.value })">
                        <option value="open">Aberto</option>
                        <option value="pending">Pendente</option>
                        <option value="closed">Fechado</option>
                      </select>
                    </li>
                    <li class="list-inline-item d-none d-lg-inline-block">
                      <button type="button" class="btn nav-btn" @click="showProfile = !showProfile" title="Detalhes">
                        <i class="ri-user-2-line"></i>
                      </button>
                    </li>
                  </ul>
                </div>
              </div>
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

                <li v-for="m in messages" :key="m.id" :class="{ right: m.sender === 'agent' }">
                  <div class="conversation-list">
                    <div class="chat-avatar">
                      <span class="avatar-title rounded-circle bg-primary-subtle text-primary" style="width:36px;height:36px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;">
                        {{ m.sender === 'agent' ? initials(m.senderName) : initials(activeConversation.contactName) }}
                      </span>
                    </div>
                    <div class="user-chat-content position-relative">
                      <div class="ctext-wrap">
                        <div class="ctext-wrap-content" style="min-width:180px;">
                          <!-- mídia -->
                          <template v-if="!m.deleted && isMedia(m)">
                            <a v-if="m.waType === 'image' && mediaSrc(m)" :href="mediaSrc(m)" target="_blank" rel="noopener">
                              <img :src="mediaSrc(m)" alt="Foto" class="rounded mb-2" style="max-width:300px;width:100%;height:auto;display:block;">
                            </a>
                            <video v-else-if="m.waType === 'video' && mediaSrc(m)" controls preload="metadata" :src="mediaSrc(m)" class="rounded mb-2" style="max-width:320px;width:100%;display:block;"></video>
                            <audio v-else-if="(m.waType === 'audio' || m.waType === 'voice') && mediaSrc(m)" controls preload="none" :src="mediaSrc(m)" class="mb-2" style="max-width:280px;width:100%;display:block;"></audio>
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
                          <p v-else class="mb-0" :class="{ 'fst-italic text-muted': m.deleted }">
                            <i v-if="m.deleted" class="ri-error-warning-line me-1"></i>
                            {{ m.text }}
                            <span v-if="m.editedAt && !m.deleted" class="text-muted" style="font-size:11px;">(editada)</span>
                          </p>
                          <p class="chat-time mb-0">
                            <i v-if="m.pinned" class="ri-pushpin-line align-middle text-warning" title="Fixada"></i>
                            <i class="ri-time-line align-middle"></i> <span class="align-middle">{{ fmtMsgTime(m.timestamp) }}</span>
                            <i v-if="m.sender === 'agent' && m.externalStatus === 'read'" class="ri-check-double-line align-middle text-info ms-1"></i>
                            <i v-else-if="m.sender === 'agent'" class="ri-check-line align-middle ms-1"></i>
                          </p>
                        </div>
                      </div>
                      <div class="conversation-name">{{ m.senderName }}</div>
                      <!-- ações na mensagem -->
                      <div v-if="editingMessageId !== m.id" class="msg-actions">
                        <button type="button" class="btn btn-sm btn-light border py-0 px-1" :title="m.pinned ? 'Desafixar' : 'Fixar por 7 dias'" @click="togglePin(m)"><i class="ri-pushpin-line"></i></button>
                        <button v-if="!m.deleted" type="button" class="btn btn-sm btn-light border py-0 px-1" title="Editar" @click="startEdit(m)"><i class="ri-pencil-line"></i></button>
                        <button v-if="!m.deleted" type="button" class="btn btn-sm btn-light border py-0 px-1 text-danger" title="Apagar para todos" @click="deleteMsg(m)"><i class="ri-delete-bin-line"></i></button>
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

              <!-- Composer -->
              <form v-if="!isRecording" class="row g-0 align-items-center" @submit.prevent="sendMessage">
                <div class="col-auto d-flex align-items-center">
                  <button type="button" class="btn btn-light border rounded-circle p-2 me-2" :class="{ active: showAttach }" title="Anexar (foto, vídeo, documento)" @click="toggleAttach">
                    <i class="ri-attachment-2 font-size-18"></i>
                  </button>
                  <button type="button" class="btn btn-light border rounded-circle p-2 me-2" title="Gravar áudio" @click="startRecording">
                    <i class="ri-mic-line font-size-18"></i>
                  </button>
                </div>
                <div class="col">
                  <input v-model="newMessage" type="text" class="form-control form-control-lg bg-light border-light" :placeholder="pendingMedia && pendingMedia.base64 ? 'Legenda (opcional)...' : 'Digite uma mensagem...'">
                </div>
                <div class="col-auto">
                  <div class="chat-input-links ms-md-2 me-md-0">
                    <ul class="list-inline mb-0">
                      <li class="list-inline-item">
                        <button type="submit" class="btn btn-primary font-size-16 btn-lg chat-send waves-effect waves-light" :disabled="sending || (!newMessage.trim() && !(pendingMedia && pendingMedia.base64))">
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
          <div class="px-3 px-lg-4 pt-3 pt-lg-4">
            <div class="user-chat-nav text-end">
              <button type="button" class="btn nav-btn" @click="showProfile = false">
                <i class="ri-close-line"></i>
              </button>
            </div>
          </div>

          <div class="text-center p-4 border-bottom">
            <div class="mb-4">
              <span class="avatar-title rounded-circle bg-primary-subtle text-primary mx-auto" style="width:96px;height:96px;display:inline-flex;align-items:center;justify-content:center;font-size:28px;font-weight:600;">
                {{ initials(activeConversation.contactName) }}
              </span>
            </div>
            <h5 class="font-size-16 mb-1 text-truncate">{{ activeConversation.contactName }}</h5>
            <p class="text-muted text-truncate mb-1">
              <span class="badge" :class="statusBadge(activeConversation.status)">{{ statusLabel(activeConversation.status) }}</span>
            </p>
          </div>

          <div class="p-4 user-profile-desc">
            <div class="text-muted">
              <p class="mb-4">Informações do contato e do atendimento.</p>
            </div>
            <div>
              <p class="text-muted mb-1">Nome</p>
              <h5 class="font-size-14">{{ activeConversation.contactName }}</h5>
            </div>
            <div class="mt-4">
              <p class="text-muted mb-1">Telefone</p>
              <h5 class="font-size-14">{{ activeConversation.contactPhone }}</h5>
            </div>
            <div class="mt-4">
              <p class="text-muted mb-1">Departamento</p>
              <h5 class="font-size-14">{{ activeConversation.departmentName || '—' }}</h5>
            </div>
            <div class="mt-4">
              <p class="text-muted mb-1">Responsável</p>
              <h5 class="font-size-14 mb-0">{{ activeConversation.assigneeName || 'Não atribuído' }}</h5>
            </div>
            <div class="mt-4">
              <p class="text-muted mb-1">Conexão WhatsApp</p>
              <h5 class="font-size-14 mb-0">{{ activeConversation.whatsappConnectionName || '—' }}</h5>
            </div>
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
            <p class="text-muted">Cadastre um contato para iniciar um atendimento manual.</p>
            <div v-if="createError" class="alert alert-danger py-2">{{ createError }}</div>
            <div class="mb-3">
              <label class="form-label">Nome do contato</label>
              <input v-model="newConv.contactName" type="text" class="form-control" placeholder="Ex: Maria Silva">
            </div>
            <div class="mb-3">
              <label class="form-label">Telefone (WhatsApp)</label>
              <input v-model="newConv.contactPhone" type="text" class="form-control" placeholder="+55 11 99999-0000">
            </div>
            <div class="mb-3">
              <label class="form-label">Departamento</label>
              <select v-model="newConv.departmentId" class="form-select">
                <option value="">Selecione (opcional)</option>
                <option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }}</option>
              </select>
            </div>
            <div class="mb-0" v-if="connections.length">
              <label class="form-label">Conexão WhatsApp (número que vai enviar)</label>
              <select v-model="newConv.whatsappConnectionId" class="form-select">
                <option value="">Automática (padrão/departamento)</option>
                <option v-for="w in connections" :key="w.id" :value="w.id">{{ w.name }}{{ w.phone ? ' • +' + w.phone : '' }}</option>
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
