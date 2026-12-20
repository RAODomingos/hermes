<script setup>
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import api from '../services/api';

const router = useRouter();
const loading = ref(true);
const contacts = ref([]);
const search = ref('');
const error = ref('');

const selected = ref(null);
const detailLoading = ref(false);
const showModal = ref(false);
const saving = ref(false);
const form = ref({ name: '', email: '', note: '' });
const saveError = ref('');

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return contacts.value;
  return contacts.value.filter((c) =>
    String(c.name || '').toLowerCase().includes(q) ||
    String(c.phone || '').toLowerCase().includes(q) ||
    String(c.email || '').toLowerCase().includes(q)
  );
});

function initials(name) {
  return String(name || '?').split(' ').filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('') || '?';
}

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const { data } = await api.get('/contacts');
    contacts.value = Array.isArray(data) ? data : [];
  } catch (e) {
    error.value = e.response?.data?.error || 'Erro ao carregar contatos.';
  } finally {
    loading.value = false;
  }
}

async function openContact(contact) {
  detailLoading.value = true;
  saveError.value = '';
  try {
    const { data } = await api.get(`/contacts/${encodeURIComponent(contact.phone)}`);
    selected.value = data;
    form.value = { name: data.name || '', email: data.email || '', note: data.note || '' };
    showModal.value = true;
  } catch (e) {
    alert(e.response?.data?.error || 'Erro ao carregar contato.');
  } finally {
    detailLoading.value = false;
  }
}

async function save() {
  if (!selected.value) return;
  saveError.value = '';
  if (!form.value.name.trim()) { saveError.value = 'Nome é obrigatório.'; return; }
  saving.value = true;
  try {
    await api.put(`/contacts/${encodeURIComponent(selected.value.phone)}`, {
      name: form.value.name,
      email: form.value.email,
      note: form.value.note,
    });
    showModal.value = false;
    await load();
  } catch (e) {
    saveError.value = e.response?.data?.error || 'Erro ao salvar contato.';
  } finally {
    saving.value = false;
  }
}

function openConversation(id) {
  router.push(`/conversations/${id}`);
}

onMounted(load);
</script>

<template>
  <div class="p-4 p-lg-4">
    <div class="d-flex align-items-start justify-content-between mb-4 gap-3 flex-wrap">
      <div>
        <h4 class="mb-1">Contatos</h4>
        <p class="text-muted mb-0">Clientes que já conversaram pelo WhatsApp.</p>
      </div>
      <div class="d-flex gap-2">
        <div class="input-group" style="min-width: 260px;">
          <span class="input-group-text bg-white"><i class="ri-search-line"></i></span>
          <input v-model="search" type="text" class="form-control" placeholder="Buscar por nome, telefone ou e-mail">
        </div>
      </div>
    </div>

    <div v-if="loading" class="text-center py-5"><div class="spinner-border text-primary"></div></div>

    <div v-else-if="error" class="alert alert-danger">{{ error }}</div>

    <div v-else class="card">
      <div class="card-body p-0">
        <div v-if="filtered.length === 0" class="text-center py-5">
          <div class="avatar-lg mx-auto mb-3">
            <span class="avatar-title rounded-circle bg-light text-muted" style="width:72px;height:72px;display:inline-flex;align-items:center;justify-content:center;">
              <i class="ri-contacts-line font-size-24"></i>
            </span>
          </div>
          <h5 class="mb-1">Nenhum contato encontrado</h5>
          <p class="text-muted mb-0">Os contatos aparecem aqui quando há conversas registradas.</p>
        </div>

        <div v-else class="table-responsive">
          <table class="table table-hover align-middle mb-0">
            <thead class="table-light">
              <tr>
                <th>Contato</th>
                <th>Telefone</th>
                <th>E-mail</th>
                <th>Tags</th>
                <th class="text-nowrap">Conversas</th>
                <th>Última mensagem</th>
                <th class="text-end">Ações</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in filtered" :key="c.phone">
                <td>
                  <div class="d-flex align-items-center gap-3">
                    <img v-if="c.avatarUrl" :src="c.avatarUrl" class="rounded-circle" style="width:36px;height:36px;object-fit:cover;" :alt="c.name">
                    <span v-else class="avatar-title rounded-circle bg-primary-subtle text-primary" style="width:36px;height:36px;display:inline-flex;align-items:center;justify-content:center;font-weight:600;font-size:13px;">
                      {{ initials(c.name) }}
                    </span>
                    <div class="min-width-0">
                      <div class="fw-semibold text-truncate" style="max-width: 220px;">{{ c.name || 'Sem nome' }}</div>
                      <small class="text-muted" v-if="c.note">{{ c.note.length > 40 ? c.note.slice(0, 40) + '…' : c.note }}</small>
                    </div>
                  </div>
                </td>
                <td class="text-nowrap">{{ c.phone }}</td>
                <td class="text-muted">{{ c.email || '—' }}</td>
                <td>
                  <div class="d-flex flex-wrap gap-1">
                    <span v-for="t in (c.tags || []).slice(0, 3)" :key="t" class="badge rounded-pill bg-primary-subtle text-primary">{{ t }}</span>
                    <span v-if="(c.tags || []).length > 3" class="badge rounded-pill bg-light text-muted border">+{{ c.tags.length - 3 }}</span>
                    <span v-if="!(c.tags || []).length" class="text-muted">—</span>
                  </div>
                </td>
                <td class="text-nowrap">
                  <span class="badge bg-light text-body border">{{ c.conversationsCount || 0 }}</span>
                  <small v-if="c.openConversations" class="text-success ms-2">{{ c.openConversations }} aberta{{ c.openConversations === 1 ? '' : 's' }}</small>
                </td>
                <td>
                  <div class="text-truncate" style="max-width: 260px;" :title="c.lastMessage">{{ c.lastMessage || '—' }}</div>
                  <small class="text-muted">{{ fmtDate(c.lastMessageAt) }}</small>
                </td>
                <td class="text-end text-nowrap">
                  <button class="btn btn-sm btn-soft-primary" @click="openContact(c)" :disabled="detailLoading">
                    <i class="ri-eye-line me-1"></i>Ver
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div v-if="showModal && selected" class="modal fade show" tabindex="-1" style="display:block; background:rgba(0,0,0,.4);">
      <div class="modal-dialog modal-dialog-centered modal-lg">
        <div class="modal-content">
          <div class="modal-header">
            <div>
              <h5 class="modal-title mb-0">{{ selected.name || 'Contato' }}</h5>
              <small class="text-muted">{{ selected.phone }}</small>
            </div>
            <button type="button" class="btn-close" @click="showModal=false"></button>
          </div>
          <div class="modal-body">
            <div v-if="saveError" class="alert alert-danger py-2">{{ saveError }}</div>
            <div class="row g-3">
              <div class="col-md-6">
                <label class="form-label">Nome</label>
                <input v-model="form.name" type="text" class="form-control" maxlength="120">
              </div>
              <div class="col-md-6">
                <label class="form-label">E-mail</label>
                <input v-model="form.email" type="email" class="form-control" placeholder="email@exemplo.com">
              </div>
              <div class="col-12">
                <label class="form-label">Comentário interno (sobre o cliente)</label>
                <textarea v-model="form.note" class="form-control" rows="3" maxlength="2000" placeholder="Observações sobre o cliente..."></textarea>
                <div class="form-text">Esse comentário aparece nas conversas desse cliente.</div>
              </div>
              <div class="col-12">
                <label class="form-label">Tags do cliente</label>
                <div class="d-flex flex-wrap gap-1">
                  <span v-for="t in (selected.tags || [])" :key="t" class="badge rounded-pill bg-primary-subtle text-primary">{{ t }}</span>
                  <span v-if="!(selected.tags || []).length" class="text-muted small">Nenhuma tag.</span>
                </div>
                <div class="form-text">As tags são do cliente e podem ser gerenciadas no painel da conversa (Atendimentos).</div>
              </div>
            </div>

            <hr>
            <h6 class="mb-3">Conversas do contato</h6>
            <div v-if="!selected.conversations?.length" class="text-muted small">Nenhuma conversa.</div>
            <div v-else class="list-group list-group-flush">
              <button
                v-for="conv in selected.conversations"
                :key="conv.id"
                type="button"
                class="list-group-item list-group-item-action d-flex align-items-center justify-content-between gap-3 px-0"
                @click="openConversation(conv.id)"
              >
                <div class="min-width-0">
                  <div class="text-truncate" style="max-width: 520px;">{{ conv.lastMessage || 'Sem mensagens' }}</div>
                  <small class="text-muted">{{ fmtDate(conv.lastMessageAt || conv.createdAt) }}</small>
                </div>
                <span class="badge" :class="conv.status === 'open' ? 'bg-success-subtle text-success' : (conv.status === 'pending' ? 'bg-warning-subtle text-warning' : 'bg-secondary-subtle text-secondary')">
                  {{ conv.status === 'open' ? 'Aberta' : (conv.status === 'pending' ? 'Pendente' : 'Fechada') }}
                </span>
              </button>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-link" @click="showModal=false">Fechar</button>
            <button type="button" class="btn btn-primary" :disabled="saving" @click="save">
              <span v-if="saving" class="spinner-border spinner-border-sm me-1"></span>
              Salvar contato
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
