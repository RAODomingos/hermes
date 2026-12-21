<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import api from '../services/api';
import DepartmentsView from './DepartmentsView.vue';
import UsersView from './UsersView.vue';
import { alertSettings, DEFAULT_ALERT_SETTINGS, saveAlertSettings, playAlertSound } from '../services/alertSettings';

const route = useRoute();
const activeTab = ref(route.query.tab || 'general');
watch(() => route.query.tab, (t) => { if (t) activeTab.value = String(t); });

const loading = ref(true);
const server = ref(null);
const connections = ref([]);
const departments = ref([]);
const remoteInboxes = ref([]);
const remoteLoading = ref(false);
const message = ref('');
const error = ref('');

// Alertas (aba Geral): som ao receber + tempos sem resposta (amarelo/vermelho)
const alertForm = ref({ ...alertSettings.value });
const savingAlerts = ref(false);
const notifPerm = ref(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
async function requestNotifications() {
  if (typeof Notification === 'undefined') return;
  notifPerm.value = await Notification.requestPermission();
}
async function saveAlerts() {
  const yellow = Math.round(Number(alertForm.value.yellowAfterMinutes));
  const red = Math.round(Number(alertForm.value.redAfterMinutes));
  if (!Number.isFinite(yellow) || yellow < 1 || !Number.isFinite(red) || red < 1) {
    showErr('Informe os tempos em minutos (mínimo de 1).');
    return;
  }
  if (red <= yellow) {
    showErr('O tempo do vermelho precisa ser maior que o do amarelo.');
    return;
  }
  savingAlerts.value = true;
  try {
    const data = await saveAlertSettings({ soundEnabled: !!alertForm.value.soundEnabled, yellowAfterMinutes: yellow, redAfterMinutes: red });
    alertForm.value = { ...data };
    showMsg('Alertas salvos. As cores e o som valem para todos os usuários.');
  } catch (e) {
    showErr(e.response?.data?.error || 'Erro ao salvar alertas.');
  } finally {
    savingAlerts.value = false;
  }
}

const showModal = ref(false);
const modalMode = ref('create'); // create | import | edit
const saving = ref(false);
const editing = ref(null);
const pairFor = ref(null); // connection id com formulário de pareamento aberto
const pairPhone = ref('');
const actionLoading = ref({});
const liveStatus = ref({}); // connId -> payload mais recente vindo da API
const timers = {};

function emptyForm() {
  return {
    name: '', remoteName: '', serverUrl: '', inboxId: '', inboxToken: '',
    webhookSecret: '', departmentId: '', enabled: true, autoSend: true,
    historyDays: 90, systemName: 'ChatZap',
    sessionMode: '', reopenAfterHours: '',
  };
}
const attendance = ref({ mode: 'reopen_2h', reopenAfterHours: 2 }); // padrão global (fallback sem setor)
function sessionLabel(conn) {
  // Política definida por setor (departamento); conexão sem setor usa o padrão.
  const dep = departments.value.find((d) => d.id === conn.departmentId);
  const mode = dep?.sessionMode || attendance.value.mode;
  if (mode === 'unique') return 'Conversa única';
  if (mode === 'continuous') return 'Contínua';
  const hours = dep?.reopenAfterHours ?? attendance.value.reopenAfterHours;
  return `Reabrir em ${hours}h`;
}
const form = ref(emptyForm());
const modalError = ref('');

function showMsg(t) { message.value = t; error.value = ''; }
function showErr(t) { error.value = t; message.value = ''; }
function setBusy(key, v) { actionLoading.value = { ...actionLoading.value, [key]: v }; }
function isBusy(connId, action) { return !!actionLoading.value[`${connId}:${action}`]; }

function statusOf(conn) {
  return liveStatus.value[conn.id]?.status || conn.status || 'disconnected';
}
function qrOf(conn) {
  const qr = liveStatus.value[conn.id]?.qr_code;
  if (!qr) return '';
  return qr.startsWith('data:') ? qr : `data:image/png;base64,${qr}`;
}
function pairCodeOf(conn) {
  return liveStatus.value[conn.id]?.pair_code || '';
}
function statusBadgeClass(status) {
  if (status === 'connected') return 'bg-success-subtle text-success';
  if (status === 'connecting') return 'bg-warning-subtle text-warning';
  if (status === 'hibernated') return 'bg-info-subtle text-info';
  return 'bg-secondary-subtle text-secondary';
}
function depName(id) {
  return departments.value.find((d) => d.id === id)?.name || 'Sem vínculo';
}
function webhookUrl(conn) {
  // Mesma origem pública (via proxy /api do Vite ou lngrok) — sem trocar de porta.
  const base = window.location.origin;
  return `${base}/api/webhooks/orkesio?connectionId=${encodeURIComponent(conn.id)}`;
}

async function loadAll() {
  loading.value = true;
  try {
    const [s, c, d, att, alerts] = await Promise.all([
      api.get('/settings/whatsapp/server'),
      api.get('/settings/whatsapp/connections'),
      api.get('/departments'),
      api.get('/settings/attendance').catch(() => ({ data: { mode: 'reopen_2h', reopenAfterHours: 2 } })),
      api.get('/settings/alerts').catch(() => ({ data: null })),
    ]);
    server.value = s.data;
    connections.value = c.data;
    departments.value = d.data;
    attendance.value = att.data;
    if (alerts.data) {
      alertSettings.value = { ...DEFAULT_ALERT_SETTINGS, ...alerts.data };
      alertForm.value = { ...alertSettings.value };
    }
    connections.value.filter((c) => c.status === 'connecting').forEach((c) => startPolling(c.id, false));
    showErr('');
  } catch (e) {
    showErr(e.response?.data?.error || 'Erro ao carregar configurações.');
  } finally { loading.value = false; }
}

async function reloadConnections() {
  const { data } = await api.get('/settings/whatsapp/connections');
  connections.value = data;
}

function upsertConnection(conn) {
  const idx = connections.value.findIndex((c) => c.id === conn.id);
  if (idx >= 0) connections.value[idx] = { ...connections.value[idx], ...conn };
  else connections.value.push(conn);
}

// Polling de status enquanto connecting (QR muda a cada ~20s; buscamos a cada 4s)
function startPolling(connId, notify = true) {
  stopPolling(connId);
  timers[connId] = setInterval(async () => {
    try {
      const { data } = await api.get(`/settings/whatsapp/connections/${connId}/status`);
      liveStatus.value = { ...liveStatus.value, [connId]: data.data };
      if (data.connection) upsertConnection(data.connection);
      const st = data.data?.status;
      if (st && st !== 'connecting') {
        stopPolling(connId);
        if (notify) showMsg(st === 'connected' ? 'WhatsApp conectado!' : `Status atual: ${st}`);
      }
    } catch {
      // mantém tentando até sair do connecting ou usuário parar
    }
  }, 4000);
}
function stopPolling(connId) {
  if (timers[connId]) { clearInterval(timers[connId]); delete timers[connId]; }
}
onBeforeUnmount(() => Object.keys(timers).forEach(stopPolling));

async function loadRemoteInboxes() {
  remoteLoading.value = true;
  try {
    const { data } = await api.get('/settings/whatsapp/remote-inboxes');
    remoteInboxes.value = Array.isArray(data) ? data : [];
  } catch {
    remoteInboxes.value = [];
  } finally { remoteLoading.value = false; }
}

function openCreate(mode = 'create') {
  editing.value = null;
  modalMode.value = mode;
  form.value = { ...emptyForm(), serverUrl: server.value?.serverUrl || '' };
  modalError.value = '';
  showModal.value = true;
  if (mode === 'import') loadRemoteInboxes();
}

function openEdit(conn) {
  editing.value = conn;
  modalMode.value = 'edit';
  form.value = {
    ...emptyForm(),
    name: conn.name || '', serverUrl: conn.serverUrl || '', inboxId: conn.inboxId || '',
    inboxToken: '', webhookSecret: '', departmentId: conn.departmentId || '',
    enabled: !!conn.enabled, autoSend: !!conn.autoSend,
    sessionMode: conn.sessionMode || '', reopenAfterHours: conn.reopenAfterHours ?? '',
  };
  modalError.value = '';
  showModal.value = true;
}

function onPickRemoteInbox(event) {
  const inbox = remoteInboxes.value.find((i) => i.id === event.target.value);
  if (!inbox) return;
  form.value.inboxId = inbox.id;
  form.value.name = inbox.name || form.value.name;
  if (inbox.token) form.value.inboxToken = inbox.token;
}

async function saveConnection() {
  modalError.value = '';
  saving.value = true;
  try {
    const basePayload = {
      name: form.value.name.trim(),
      departmentId: form.value.departmentId || null,
      enabled: form.value.enabled,
      autoSend: form.value.autoSend,
    };
    if (modalMode.value === 'create') {
      const { data } = await api.post('/settings/whatsapp/connections/create-inbox', {
        ...basePayload,
        remoteName: form.value.remoteName.trim() || undefined,
        systemName: form.value.systemName || undefined,
      });
      connections.value.push(data);
      showMsg(`Inbox "${data.remoteName || data.name}" criada no Orkesio. Agora clique em Conectar para parear o WhatsApp.`);
    } else if (modalMode.value === 'import') {
      const { data } = await api.post('/settings/whatsapp/connections/import', {
        ...basePayload,
        serverUrl: form.value.serverUrl.trim() || undefined,
        inboxId: form.value.inboxId.trim(),
        inboxToken: form.value.inboxToken.trim(),
        webhookSecret: form.value.webhookSecret.trim() || undefined,
      });
      connections.value.push(data);
      showMsg('Conexão importada com sucesso.');
    } else {
      const payload = { ...basePayload };
      if (form.value.inboxToken.trim()) payload.inboxToken = form.value.inboxToken.trim();
      if (form.value.webhookSecret.trim()) payload.webhookSecret = form.value.webhookSecret.trim();
      const { data } = await api.put(`/settings/whatsapp/connections/${editing.value.id}`, payload);
      upsertConnection(data);
      showMsg('Conexão atualizada.');
    }
    showModal.value = false;
  } catch (e) {
    modalError.value = e.response?.data?.error || 'Erro ao salvar conexão.';
  } finally { saving.value = false; }
}

async function removeConn(conn) {
  if (!confirm(`Remover a conexão "${conn.name}" do ChatZap?\n\nIsso NÃO apaga a inbox no Orkesio nem desconecta o WhatsApp.`)) return;
  setBusy(conn.id + ':delete', true);
  try {
    await api.delete(`/settings/whatsapp/connections/${conn.id}`);
    stopPolling(conn.id);
    connections.value = connections.value.filter((c) => c.id !== conn.id);
    showMsg('Conexão removida do ChatZap.');
  } catch (e) {
    showErr(e.response?.data?.error || 'Erro ao remover conexão.');
  } finally { setBusy(conn.id + ':delete', false); }
}

async function runAction(conn, action, body) {
  setBusy(`${conn.id}:${action}`, true);
  try {
    const method = action === 'status' ? 'get' : 'post';
    const { data } = await api[method](`/settings/whatsapp/connections/${conn.id}/${action}`, body || {});
    if (!data.ok) throw new Error(data.error || 'Falha na ação.');
    if (data.data) liveStatus.value = { ...liveStatus.value, [conn.id]: data.data };
    if (data.connection) upsertConnection(data.connection);
    return data;
  } catch (e) {
    showErr(e.response?.data?.error || e.message || `Falha ao executar ${action}.`);
    return null;
  } finally { setBusy(`${conn.id}:${action}`, false); }
}

async function doTest(conn) {
  const data = await runAction(conn, 'test');
  if (data) showMsg(`Conexão "${conn.name}": token OK (level: ${data.data?.level || '—'}).`);
}

async function doConnect(conn, usePairCode = false) {
  const body = {};
  if (usePairCode) {
    if (!pairPhone.value.trim()) { showErr('Informe o telefone com DDI para parear por código.'); return; }
    body.phone = pairPhone.value.trim();
  }
  const data = await runAction(conn, 'connect', body);
  if (data) {
    showMsg('Pareamento iniciado. Escaneie o QR Code ou digite o código no WhatsApp.');
    startPolling(conn.id);
  }
}

async function doStatus(conn) {
  const data = await runAction(conn, 'status');
  if (data) showMsg(`Status de "${conn.name}": ${data.data?.status || '—'}`);
}

async function doDisconnect(conn) {
  if (!confirm(`Desconectar o WhatsApp de "${conn.name}"?`)) return;
  const data = await runAction(conn, 'disconnect');
  if (data) { stopPolling(conn.id); showMsg('Inbox desconectada.'); }
}

async function doReset(conn) {
  if (!confirm(`Reiniciar a conexão de "${conn.name}"? Use se travar no "connecting".`)) return;
  const data = await runAction(conn, 'reset');
  if (data) showMsg('Conexão reiniciada. Gere um novo QR Code.');
}

async function doRegisterWebhook(conn) {
  // Envia a URL p?blica real (ngrok/dom?nio) para o backend registrar no Orkesio.
  const data = await runAction(conn, 'webhook/register', { url: webhookUrl(conn) });
  if (data) {
    showMsg(data.warning ? `Aten??o: ${data.warning}` : `Webhook registrado para "${conn.name}".`);
    if (data.warning) error.value = data.warning;
  }
}

async function doSyncChats(conn) {
  setBusy(`${conn.id}:sync-chats`, true);
  try {
    const { data } = await api.post(`/settings/whatsapp/connections/${conn.id}/sync-chats?limit=100`);
    showMsg(`Sincronização concluída: ${data.total} conversa(s) no Orkesio, ${data.imported} nova(s) importada(s).`);
  } catch (e) {
    showErr(e.response?.data?.error || 'Erro ao sincronizar conversas.');
  } finally { setBusy(`${conn.id}:sync-chats`, false); }
}

onMounted(loadAll);
</script>

<template>
  <div class="p-4 p-lg-4">
    <div class="mb-4">
      <h4 class="mb-1">Configurações</h4>
      <p class="text-muted mb-0">Centralize as configurações do sistema e dos canais de atendimento.</p>
    </div>

    <div v-if="message && !error" class="alert alert-success py-2">{{ message }}</div>
    <div v-if="error" class="alert alert-danger py-2">{{ error }}</div>

    <div class="card settings-tabs-card mb-4">
      <div class="card-header">
        <ul class="nav nav-tabs nav-tabs-custom">
          <li class="nav-item"><a class="nav-link" :class="{active: activeTab==='general'}" href="#" @click.prevent="activeTab='general'"><i class="ri-settings-3-line me-1"></i> Geral</a></li>
          <li class="nav-item"><a class="nav-link" :class="{active: activeTab==='channels'}" href="#" @click.prevent="activeTab='channels'"><i class="ri-plug-line me-1"></i> Canais</a></li>
          <li class="nav-item"><a class="nav-link" :class="{active: activeTab==='departments'}" href="#" @click.prevent="activeTab='departments'"><i class="ri-building-4-line me-1"></i> Departamentos</a></li>
          <li class="nav-item"><a class="nav-link" :class="{active: activeTab==='users'}" href="#" @click.prevent="activeTab='users'"><i class="ri-team-line me-1"></i> Usuários</a></li>
        </ul>
      </div>
    </div>

    <!-- ===================== GERAL / ALERTAS ===================== -->
    <template v-if="activeTab==='general'">
      <div class="card mb-4">
        <div class="card-body">
          <h5 class="mb-1"><i class="ri-alarm-warning-line text-primary me-1"></i>Alertas de mensagens</h5>
          <p class="text-muted font-size-13 mb-4">Som quando o cliente envia mensagem e cores por tempo sem resposta do atendimento na lista de conversas. Configuração geral: vale para todos os usuários (alteração só por administrador).</p>

          <div class="form-check form-switch mb-4">
            <input v-model="alertForm.soundEnabled" type="checkbox" class="form-check-input" id="alertSoundEnabled">
            <label class="form-check-label" for="alertSoundEnabled">Tocar som quando o cliente enviar mensagem</label>
            <div class="form-text">Vale em qualquer tela do sistema (a aba precisa estar aberta; o navegador pode exigir uma primeira interação com a página).</div>
          </div>

          <div class="d-flex flex-wrap align-items-center gap-2 mb-4">
            <button type="button" class="btn btn-light" :disabled="notifPerm !== 'default'" @click="requestNotifications"><i class="ri-notification-3-line me-1"></i>Permitir notificações do navegador</button>
            <span v-if="notifPerm === 'granted'" class="small text-success">Ativadas — você será avisado mesmo com a aba em segundo plano.</span>
            <span v-else-if="notifPerm === 'denied'" class="small text-danger">Bloqueadas no navegador. Libere nas permissões do site para receber os avisos.</span>
            <span v-else-if="notifPerm === 'unsupported'" class="small text-muted">Este navegador não suporta notificações.</span>
          </div>

          <div class="row g-3 align-items-end mb-3">
            <div class="col-md-4">
              <label class="form-label" for="alertYellow">Amarelo após (minutos sem resposta)</label>
              <input v-model.number="alertForm.yellowAfterMinutes" type="number" min="1" max="1440" class="form-control" id="alertYellow">
            </div>
            <div class="col-md-4">
              <label class="form-label" for="alertRed">Vermelho após (minutos sem resposta)</label>
              <input v-model.number="alertForm.redAfterMinutes" type="number" min="2" max="10080" class="form-control" id="alertRed">
            </div>
            <div class="col-md-4">
              <button type="button" class="btn btn-light" @click="playAlertSound({ force: true })"><i class="ri-volume-up-line me-1"></i>Testar som</button>
            </div>
          </div>

          <ul class="list-unstyled small mb-4">
            <li class="mb-1"><span class="d-inline-block rounded-circle me-2" style="width:9px;height:9px;background:#22c55e;"></span><strong>Nova:</strong> cliente aguardando resposta (fundo verde + balão “Nova”).</li>
            <li class="mb-1"><span class="d-inline-block rounded-circle me-2" style="width:9px;height:9px;background:#eab308;"></span><strong>Amarelo:</strong> sem resposta do atendimento há {{ alertForm.yellowAfterMinutes }} min ou mais.</li>
            <li><span class="d-inline-block rounded-circle me-2" style="width:9px;height:9px;background:#ef4444;"></span><strong>Vermelho:</strong> sem resposta do atendimento há {{ alertForm.redAfterMinutes }} min ou mais.</li>
          </ul>

          <button type="button" class="btn btn-primary" :disabled="savingAlerts" @click="saveAlerts">
            <span v-if="savingAlerts" class="spinner-border spinner-border-sm me-1" role="status"></span>Salvar alertas
          </button>
        </div>
      </div>
    </template>

    <!-- ===================== CANAIS ===================== -->
    <template v-if="activeTab==='channels'">
      <div class="alert alert-light border mb-4">
        <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
          <div class="font-size-13">
            <i class="ri-server-line me-1 text-primary"></i>
            <strong>Servidor Orkesio (.env):</strong>
            <code>{{ server?.serverUrl || 'não configurado (ORKESIO_SERVER_URL)' }}</code>
            <span class="ms-3 text-muted">Admin Token:</span>
            <code>{{ server?.hasAdminToken ? server.adminTokenMasked : 'não configurado' }}</code>
          </div>
          <span class="badge bg-primary-subtle text-primary">{{ connections.length }} conexão(ões) WhatsApp</span>
        </div>
        <div v-if="!server?.hasAdminToken" class="form-text mt-2">
          Sem <code>ORKESIO_ADMIN_TOKEN</code> você não consegue <strong>criar novas inboxes</strong> pela tela, mas pode <strong>importar</strong> uma inbox já existente (id + token dela).
        </div>
      </div>

      <div class="d-flex align-items-center justify-content-between mb-3">
        <div>
          <h5 class="mb-1"><i class="ri-whatsapp-line text-success me-1"></i>WhatsApp</h5>
          <p class="text-muted mb-0 font-size-13">Cada conexão é um número (uma inbox no Orkesio). Você pode ter vários números ao mesmo tempo.</p>
        </div>
        <div class="d-flex gap-2">
          <button class="btn btn-light" @click="openCreate('import')"><i class="ri-download-cloud-2-line me-1"></i>Importar existente</button>
          <button class="btn btn-primary" @click="openCreate('create')"><i class="ri-add-line me-1"></i>Nova conexão</button>
        </div>
      </div>

      <div v-if="loading" class="text-center py-5"><div class="spinner-border text-primary"></div></div>

      <div v-else-if="connections.length === 0" class="card">
        <div class="card-body text-center py-5">
          <div class="avatar-lg mx-auto mb-3">
            <span class="avatar-title rounded-circle bg-light text-success" style="width:72px;height:72px;display:inline-flex;align-items:center;justify-content:center;">
              <i class="ri-whatsapp-line font-size-24"></i>
            </span>
          </div>
          <h5>Nenhuma conexão WhatsApp</h5>
          <p class="text-muted mb-3">Crie uma nova inbox no Orkesio ou importe uma já existente para atender por esse número.</p>
          <div class="d-flex justify-content-center gap-2">
            <button class="btn btn-primary" @click="openCreate('create')">Criar nova conexão</button>
            <button class="btn btn-light" @click="openCreate('import')">Importar existente</button>
          </div>
        </div>
      </div>

      <div v-else class="row">
        <div v-for="conn in connections" :key="conn.id" class="col-xl-6">
          <div class="card">
            <div class="card-body">
              <div class="d-flex align-items-start justify-content-between mb-2">
                <div class="d-flex align-items-center gap-2">
                  <img v-if="conn.profilePictureUrl" :src="conn.profilePictureUrl" class="rounded-circle" style="width:40px;height:40px;object-fit:cover;" alt="">
                  <div>
                    <h5 class="mb-0"><i class="ri-whatsapp-line text-success me-1"></i>{{ conn.name }}</h5>
                    <small class="text-muted">{{ conn.profileName || conn.remoteName || conn.inboxId }}<span v-if="conn.phone"> • +{{ conn.phone }}</span></small>
                  </div>
                </div>
                <div class="d-flex align-items-center gap-1">
                  <span class="badge text-capitalize" :class="statusBadgeClass(statusOf(conn))">{{ statusOf(conn) }}</span>
                  <button class="btn btn-link text-muted p-1" @click="openEdit(conn)" title="Editar"><i class="ri-pencil-line"></i></button>
                  <button class="btn btn-link text-danger p-1" @click="removeConn(conn)" title="Remover do ChatZap"><i class="ri-delete-bin-line"></i></button>
                </div>
              </div>

              <div class="row g-2 font-size-13 mb-3">
                <div class="col-md-6"><span class="text-muted">Inbox ID:</span> <code>{{ conn.inboxId }}</code></div>
                <div class="col-md-6"><span class="text-muted">Token:</span> <code>{{ conn.hasInboxToken ? conn.inboxTokenMasked : 'não configurado' }}</code></div>
                <div class="col-md-6"><span class="text-muted">Servidor:</span> <code>{{ conn.serverUrl }}</code></div>
                <div class="col-md-6"><span class="text-muted">Departamento:</span> {{ conn.departmentId ? depName(conn.departmentId) : 'Sem vínculo' }}</div>
                <div class="col-md-6"><span class="text-muted">Envio automático:</span> {{ conn.autoSend ? 'Sim' : 'Não' }}</div>
                <div class="col-md-6"><span class="text-muted">Conversa:</span> {{ sessionLabel(conn) }}</div>
                <div class="col-md-6"><span class="text-muted">Cadastrada:</span> {{ conn.enabled ? 'Ativa' : 'Inativa' }}</div>
              </div>

              <!-- QR / pareamento -->
              <div v-if="statusOf(conn) === 'connecting' && (qrOf(conn) || pairCodeOf(conn))" class="border rounded p-3 mb-3 bg-white text-center">
                <p class="text-muted font-size-13 mb-2">
                  <i class="ri-qr-code-line me-1"></i>Escaneie no WhatsApp → Aparelhos conectados
                </p>
                <img v-if="qrOf(conn)" :src="qrOf(conn)" alt="QR Code" style="max-width:230px;width:100%;height:auto;" />
                <div v-if="pairCodeOf(conn)" class="mt-2">
                  <div class="small text-muted">ou use o código de pareamento</div>
                  <div class="fw-bold fs-4 letter-spacing-2">{{ pairCodeOf(conn) }}</div>
                </div>
                <div class="form-text mt-2">Aguardando leitura… (o QR muda a cada ~20s)</div>
              </div>

              <div v-if="pairFor === conn.id" class="border rounded p-3 mb-3">
                <label class="form-label font-size-13">Telefone com DDI para parear por código</label>
                <div class="input-group">
                  <input v-model="pairPhone" type="text" class="form-control" placeholder="5511999999999">
                  <button class="btn btn-primary" :disabled="isBusy(conn.id,'connect')" @click="doConnect(conn, true)">
                    <span v-if="isBusy(conn.id,'connect')" class="spinner-border spinner-border-sm me-1"></span>Gerar código
                  </button>
                </div>
              </div>

              <div class="d-flex flex-wrap gap-2 mb-3">
                <button class="btn btn-sm btn-primary" :disabled="isBusy(conn.id,'connect') || statusOf(conn)==='connecting'" @click="doConnect(conn)">
                  <span v-if="isBusy(conn.id,'connect')" class="spinner-border spinner-border-sm me-1"></span>
                  <i class="ri-qr-code-line me-1"></i>Conectar (QR)
                </button>
                <button class="btn btn-sm btn-light" @click="pairFor = pairFor === conn.id ? null : conn.id">
                  <i class="ri-shake-hands-line me-1"></i>Parear por código
                </button>
                <button class="btn btn-sm btn-light" :disabled="isBusy(conn.id,'status')" @click="doStatus(conn)">
                  <span v-if="isBusy(conn.id,'status')" class="spinner-border spinner-border-sm me-1"></span>Atualizar status
                </button>
                <button class="btn btn-sm btn-soft-primary" :disabled="isBusy(conn.id,'test')" @click="doTest(conn)">
                  <span v-if="isBusy(conn.id,'test')" class="spinner-border spinner-border-sm me-1"></span>Testar token
                </button>
              </div>

              <div class="d-flex flex-wrap gap-2 mb-3">
                <button class="btn btn-sm btn-soft-primary" :disabled="isBusy(conn.id+':webhook') || isBusy(conn.id,'webhook/register')" @click="doRegisterWebhook(conn)">
                  <span v-if="isBusy(conn.id,'webhook/register')" class="spinner-border spinner-border-sm me-1"></span>
                  <i class="ri-webhook-line me-1"></i>Registrar webhook
                </button>
                <button class="btn btn-sm btn-light" :disabled="isBusy(conn.id,'sync-chats')" @click="doSyncChats(conn)">
                  <span v-if="isBusy(conn.id,'sync-chats')" class="spinner-border spinner-border-sm me-1"></span>
                  <i class="ri-refresh-line me-1"></i>Sincronizar conversas
                </button>
                <button class="btn btn-sm btn-light" :disabled="isBusy(conn.id,'reset')" @click="doReset(conn)">Reiniciar conexão</button>
                <button class="btn btn-sm btn-soft-danger" :disabled="isBusy(conn.id,'disconnect')" @click="doDisconnect(conn)">Desconectar</button>
              </div>

              <div class="border rounded p-2">
                <div class="text-muted font-size-12 mb-1">Webhook desta conexão (eventos message.received, inbox.status…)</div>
                <code class="d-block font-size-12" style="word-break:break-all;">{{ webhookUrl(conn) }}</code>
                <div class="form-text" v-if="conn.hasWebhookSecret">Assinatura HMAC ativa (secret guardado).</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>

    <template v-if="activeTab==='departments'"><DepartmentsView /></template>
    <template v-if="activeTab==='users'"><UsersView /></template>
    <!-- ============ MODAL CRIAR / IMPORTAR / EDITAR ============ -->
    <div v-if="showModal" class="modal fade show" tabindex="-1" style="display:block; background:rgba(0,0,0,.4);">
      <div class="modal-dialog modal-dialog-centered modal-lg">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">
              {{ modalMode === 'create' ? 'Nova conexão WhatsApp' : modalMode === 'import' ? 'Importar conexão existente' : 'Editar conexão' }}
            </h5>
            <button type="button" class="btn-close" @click="showModal=false"></button>
          </div>
          <div class="modal-body">
            <div v-if="modalError" class="alert alert-danger py-2">{{ modalError }}</div>

            <div v-if="modalMode !== 'edit'" class="btn-group w-100 mb-3" role="group">
              <button type="button" class="btn" :class="modalMode==='create' ? 'btn-primary' : 'btn-light'" @click="modalMode='create'">Criar nova inbox</button>
              <button type="button" class="btn" :class="modalMode==='import' ? 'btn-primary' : 'btn-light'" @click="modalMode='import'; loadRemoteInboxes()">Importar existente</button>
            </div>
            <p v-if="modalMode==='create'" class="text-muted font-size-13">
              Cria uma inbox nova no servidor Orkesio (usa o Admin Token do <code>.env</code>) e já guarda o token dela aqui. Depois é só parear o número com QR Code.
            </p>
            <p v-if="modalMode==='import'" class="text-muted font-size-13">
              Para uma inbox já criada no painel Orkesio: informe o <strong>ID</strong> e o <strong>token dela</strong> (não o admin token).
            </p>

            <div v-if="modalMode==='import' && remoteInboxes.length" class="mb-3">
              <label class="form-label">Inboxes já existentes neste servidor</label>
              <select class="form-select" @change="onPickRemoteInbox">
                <option value="">Selecione para preencher automaticamente…</option>
                <option v-for="i in remoteInboxes" :key="i.id" :value="i.id">
                  {{ i.name }} — {{ i.id }}<span v-if="i.phone"> • +{{ i.phone }}</span> ({{ i.status }}){{ i.hasToken ? '' : ' • sem token na lista' }}
                </option>
              </select>
              <div class="form-text" v-if="remoteLoading">Carregando inboxes do servidor…</div>
            </div>

            <div class="row">
              <div class="col-md-6 mb-3">
                <label class="form-label">Nome da conexão (no ChatZap) *</label>
                <input v-model="form.name" type="text" class="form-control" placeholder="Ex: WhatsApp Comercial">
              </div>
              <div class="col-md-6 mb-3" v-if="modalMode==='create'">
                <label class="form-label">Nome da inbox no Orkesio</label>
                <input v-model="form.remoteName" type="text" class="form-control" placeholder="Opcional (slug automático)">
              </div>
              <div class="col-md-6 mb-3" v-if="modalMode==='import'">
                <label class="form-label">Server URL</label>
                <input v-model="form.serverUrl" type="text" class="form-control" placeholder="Padrão do .env">
              </div>
              <div class="col-md-6 mb-3" v-if="modalMode==='import'">
                <label class="form-label">Inbox ID *</label>
                <input v-model="form.inboxId" type="text" class="form-control" placeholder="Ex: r183e2ef9597845">
              </div>
              <div class="col-md-6 mb-3" v-if="modalMode==='import' || modalMode==='edit'">
                <label class="form-label">Token da inbox {{ modalMode==='edit' ? '(vazio = manter atual)' : '*' }}</label>
                <input v-model="form.inboxToken" type="password" class="form-control" placeholder="Token principal da inbox">
              </div>
              <div class="col-md-6 mb-3">
                <label class="form-label">Departamento vinculado</label>
                <select v-model="form.departmentId" class="form-select">
                  <option value="">Sem vínculo (todas)</option>
                  <option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }}</option>
                </select>
                <div class="form-text">Conversas recebidas por esta conexão entram neste departamento.</div>
              </div>
              <div class="col-md-6 mb-3" v-if="modalMode==='create'">
                <label class="form-label">Histórico ao parear (dias)</label>
                <select v-model="form.historyDays" class="form-select">
                  <option :value="0">Sem histórico (rápido)</option>
                  <option :value="30">30 dias</option>
                  <option :value="90">90 dias (padrão)</option>
                  <option :value="365">365 dias (completo, lento)</option>
                </select>
              </div>
              <div class="col-md-6 mb-3 d-flex align-items-end gap-4 pb-2">
                <div class="form-check form-switch">
                  <input v-model="form.enabled" class="form-check-input" type="checkbox" id="connEnabled">
                  <label class="form-check-label" for="connEnabled">Ativa</label>
                </div>
                <div class="form-check form-switch">
                  <input v-model="form.autoSend" class="form-check-input" type="checkbox" id="connAutoSend">
                  <label class="form-check-label" for="connAutoSend">Envio automático</label>
                </div>
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-link" @click="showModal=false">Cancelar</button>
            <button type="button" class="btn btn-primary" :disabled="saving" @click="saveConnection">
              <span v-if="saving" class="spinner-border spinner-border-sm me-1"></span>
              {{ modalMode === 'edit' ? 'Salvar alterações' : modalMode === 'create' ? 'Criar conexão' : 'Importar conexão' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Barra de abas (mesmo padrão de Recursos): ativa preenchida em toda a altura, sem branco acima */
.settings-tabs-card > .card-header {
  background: transparent;
  padding: 0 12px;
  border-bottom: 0;
}
.settings-tabs-card .nav-tabs-custom {
  border-bottom: 1px solid var(--bs-border-color);
  align-items: stretch;
}
.settings-tabs-card .nav-tabs-custom .nav-item {
  flex: 1 1 auto;
  display: flex;
}
.settings-tabs-card .nav-tabs-custom .nav-link {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: .8rem 1rem;
  font-weight: 600;
  text-align: center;
  border-radius: 10px 10px 0 0;
}
.settings-tabs-card .nav-tabs-custom .nav-item .nav-link:hover:not(.active) {
  background: #fafaff;
}
.settings-tabs-card .nav-tabs-custom .nav-item .nav-link.active {
  background: #f7f7ff;
  color: #7269ef;
}
.settings-tabs-card .nav-tabs-custom .nav-item .nav-link::after {
  bottom: 0;
  height: 3px;
}
@media (max-width: 575.98px) {
  .settings-tabs-card > .card-header {
    padding: 0 8px;
  }
  .settings-tabs-card .nav-tabs-custom .nav-item {
    flex: 1 1 33%;
  }
  .settings-tabs-card .nav-tabs-custom .nav-link {
    padding: .65rem .55rem;
    font-size: 12px;
  }
}
</style>
