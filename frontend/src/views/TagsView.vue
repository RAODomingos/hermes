<script setup>
import { onMounted, ref } from 'vue';
import api from '../services/api';
import { useAuth } from '../stores/auth';

const { state } = useAuth();
const loading = ref(true);
const tags = ref([]);
const showModal = ref(false);
const saving = ref(false);
const error = ref('');
const editing = ref(null);
const form = ref({ name: '', color: '#7269ef', description: '' });
const colors = ['#7269ef', '#06d6a0', '#ffd166', '#ef476f', '#50a5f1', '#7a7f9a', '#20c997', '#0dcaf0', '#f97316', '#343a40'];

const isAdmin = () => state.user?.role === 'admin';

function openCreate() {
  editing.value = null;
  form.value = { name: '', color: '#7269ef', description: '' };
  error.value = '';
  showModal.value = true;
}
function openEdit(tag) {
  editing.value = tag;
  form.value = { name: tag.name, color: tag.color || '#7269ef', description: tag.description || '' };
  error.value = '';
  showModal.value = true;
}
async function load() {
  loading.value = true;
  try {
    const { data } = await api.get('/tags');
    tags.value = data;
  } catch (e) {
    error.value = e.response?.data?.error || 'Erro ao carregar tags.';
  } finally {
    loading.value = false;
  }
}
async function save() {
  error.value = '';
  if (!form.value.name.trim()) { error.value = 'O nome da tag é obrigatório.'; return; }
  saving.value = true;
  try {
    if (editing.value) await api.put(`/tags/${editing.value.id}`, form.value);
    else await api.post('/tags', form.value);
    showModal.value = false;
    await load();
  } catch (err) {
    error.value = err.response?.data?.error || 'Erro ao salvar tag.';
  } finally {
    saving.value = false;
  }
}
async function removeTag(tag) {
  if (!confirm(`Excluir a tag "${tag.name}"? Ela será removida dos contatos que a utilizam.`)) return;
  try {
    await api.delete(`/tags/${tag.id}`);
    await load();
  } catch (err) {
    alert(err.response?.data?.error || 'Erro ao excluir tag.');
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div class="d-flex align-items-start justify-content-between mb-4 gap-3 flex-wrap">
      <div>
        <h5 class="mb-1">Catálogo de tags</h5>
        <p class="text-muted mb-0 font-size-13">Crie tags padronizadas com cor para organizar e identificar clientes/atendimentos.</p>
      </div>
      <button v-if="isAdmin()" class="btn btn-primary" @click="openCreate">
        <i class="ri-add-line me-1"></i>Nova tag
      </button>
    </div>

    <div v-if="loading" class="text-center py-5"><div class="spinner-border text-primary"></div></div>

    <div v-else-if="tags.length === 0" class="text-center py-5">
      <div class="avatar-lg mx-auto mb-3">
        <span class="avatar-title rounded-circle bg-light text-muted" style="width:72px;height:72px;display:inline-flex;align-items:center;justify-content:center;">
          <i class="ri-price-tag-3-line font-size-24"></i>
        </span>
      </div>
      <h5>Nenhuma tag cadastrada</h5>
      <p class="text-muted">Crie tags para padronizar a classificação dos clientes.</p>
      <button v-if="isAdmin()" class="btn btn-primary" @click="openCreate"><i class="ri-add-line me-1"></i>Criar primeira tag</button>
    </div>

    <div v-else class="table-responsive">
      <table class="table table-hover align-middle mb-0">
        <thead class="table-light">
          <tr>
            <th>Tag</th>
            <th>Descrição</th>
            <th class="text-nowrap">Contatos</th>
            <th v-if="isAdmin()" class="text-end" style="width: 100px;">Ações</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="tag in tags" :key="tag.id">
            <td>
              <span class="badge rounded-pill px-2 py-1" :style="{ backgroundColor: (tag.color || '#7269ef') + '1f', color: tag.color || '#7269ef', fontSize: '12px' }">
                <span class="rounded-circle d-inline-block me-1 align-middle" :style="{ backgroundColor: tag.color || '#7269ef', width: '8px', height: '8px' }"></span>
                {{ tag.name }}
              </span>
            </td>
            <td class="text-muted">{{ tag.description || '—' }}</td>
            <td class="text-muted text-nowrap">
              <i class="ri-message-3-line me-1"></i>{{ tag.usageCount || 0 }}
            </td>
            <td v-if="isAdmin()" class="text-end text-nowrap">
              <button class="btn btn-link text-muted p-1" @click="openEdit(tag)" title="Editar"><i class="ri-pencil-line font-size-16"></i></button>
              <button class="btn btn-link text-danger p-1" @click="removeTag(tag)" title="Excluir"><i class="ri-delete-bin-line font-size-16"></i></button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="showModal" class="modal fade show" tabindex="-1" style="display:block; background:rgba(0,0,0,.4);">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">{{ editing ? 'Editar tag' : 'Nova tag' }}</h5>
            <button type="button" class="btn-close" @click="showModal=false"></button>
          </div>
          <div class="modal-body">
            <div v-if="error" class="alert alert-danger py-2">{{ error }}</div>
            <div class="mb-3">
              <label class="form-label">Nome</label>
              <input v-model="form.name" type="text" class="form-control" placeholder="Ex: VIP, Urgente, Proposta" maxlength="40">
            </div>
            <div class="mb-3">
              <label class="form-label">Descrição</label>
              <input v-model="form.description" type="text" class="form-control" placeholder="Para que essa tag é usada? (opcional)">
            </div>
            <div>
              <label class="form-label d-block">Cor</label>
              <div class="d-flex flex-wrap gap-2 align-items-center">
                <button v-for="c in colors" :key="c" type="button" @click="form.color=c" class="rounded-circle border-0" :style="{width:'28px',height:'28px',backgroundColor:c, outline: form.color===c ? '2px solid #333' : 'none', outlineOffset:'2px'}"></button>
                <input v-model="form.color" type="color" class="form-control form-control-color ms-2" style="width:40px;" title="Cor personalizada">
              </div>
            </div>
            <div class="mt-3">
              <label class="form-label d-block">Prévia</label>
              <span class="badge rounded-pill px-3 py-2" :style="{ backgroundColor: (form.color || '#7269ef') + '1f', color: form.color || '#7269ef', fontSize: '13px' }">
                <i class="ri-price-tag-3-line me-1"></i>{{ form.name || 'Nome da tag' }}
              </span>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-link" @click="showModal=false">Cancelar</button>
            <button type="button" class="btn btn-primary" :disabled="saving" @click="save">
              <span v-if="saving" class="spinner-border spinner-border-sm me-1"></span>
              {{ editing ? 'Salvar alterações' : 'Criar tag' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
