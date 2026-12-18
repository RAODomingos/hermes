<script setup>
import { onMounted, ref } from 'vue';
import api from '../services/api';
import { useAuth } from '../stores/auth';

const { state } = useAuth();
const loading = ref(true);
const departments = ref([]);
const showModal = ref(false);
const saving = ref(false);
const error = ref('');
const editing = ref(null);
const form = ref({ name: '', color: '#7269ef', description: '', sessionMode: '', reopenAfterHours: '' });
function sessionLabel(dep) {
  if (!dep.sessionMode) return 'Padrão do sistema';
  if (dep.sessionMode === 'unique') return 'Conversa única';
  if (dep.sessionMode === 'continuous') return 'Contínua';
  return `Reabrir em ${dep.reopenAfterHours ?? 2}h`;
}
const colors = ['#7269ef','#06d6a0','#ffd166','#ef476f','#50a5f1','#7a7f9a','#20c997','#343a40'];

const isAdmin = () => state.user?.role === 'admin';
function openCreate(){ editing.value=null; form.value={name:'',color:'#7269ef',description:'',sessionMode:'',reopenAfterHours:''}; error.value=''; showModal.value=true; }
function openEdit(dep){ editing.value=dep; form.value={name:dep.name,color:dep.color||'#7269ef',description:dep.description||'',sessionMode:dep.sessionMode||'',reopenAfterHours:dep.reopenAfterHours ?? ''}; error.value=''; showModal.value=true; }
async function load(){ loading.value=true; try{ const {data}=await api.get('/departments'); departments.value=data; } finally{ loading.value=false; } }
async function save(){
  error.value=''; if(!form.value.name.trim()){ error.value='O nome do departamento é obrigatório.'; return; }
  saving.value=true;
  try {
    if (editing.value) await api.put(`/departments/${editing.value.id}`, form.value);
    else await api.post('/departments', form.value);
    showModal.value=false; await load();
  } catch(err){ error.value = err.response?.data?.error || 'Erro ao salvar departamento.'; }
  finally{ saving.value=false; }
}
async function removeDept(dep){
  if(!confirm(`Excluir o departamento "${dep.name}"?`)) return;
  await api.delete(`/departments/${dep.id}`); await load();
}
onMounted(load);
</script>

<template>
  <div class="p-4 p-lg-4">
    <div class="d-flex align-items-center justify-content-end mb-4">
      <button v-if="isAdmin()" class="btn btn-primary" @click="openCreate"><i class="ri-add-line me-1"></i>Novo departamento</button>
    </div>

    <div v-if="loading" class="text-center py-5"><div class="spinner-border text-primary"></div></div>

    <div v-else-if="departments.length === 0" class="card">
      <div class="card-body text-center py-5">
        <div class="avatar-lg mx-auto mb-3">
          <span class="avatar-title rounded-circle bg-light text-muted" style="width:72px;height:72px;display:inline-flex;align-items:center;justify-content:center;"><i class="ri-building-4-line font-size-24"></i></span>
        </div>
        <h5>Nenhum departamento</h5>
        <p class="text-muted">Crie departamentos para distribuir os atendimentos do WhatsApp.</p>
        <button v-if="isAdmin()" class="btn btn-primary" @click="openCreate"><i class="ri-add-line me-1"></i>Criar primeiro departamento</button>
      </div>
    </div>

    <div v-else class="row">
      <div v-for="dep in departments" :key="dep.id" class="col-md-6 col-xl-4">
        <div class="card">
          <div class="card-body">
            <div class="d-flex align-items-start justify-content-between mb-3">
              <div class="d-flex align-items-center">
                <div class="avatar-sm me-3">
                  <span class="avatar-title rounded-circle text-white" :style="{backgroundColor: dep.color || '#7269ef', width:'40px', height:'40px', display:'inline-flex', alignItems:'center', justifyContent:'center'}">
                    <i class="ri-building-4-line"></i>
                  </span>
                </div>
                <div>
                  <h5 class="mb-1 font-size-15">{{ dep.name }}</h5>
                  <p class="text-muted mb-0 font-size-13">{{ dep.description || 'Sem descrição' }}</p>
                </div>
              </div>
              <div v-if="isAdmin()" class="d-flex gap-1">
                <button class="btn btn-link text-muted p-1" @click="openEdit(dep)" title="Editar"><i class="ri-pencil-line"></i></button>
                <button class="btn btn-link text-danger p-1" @click="removeDept(dep)" title="Excluir"><i class="ri-delete-bin-line"></i></button>
              </div>
            </div>
            <div class="row g-2">
              <div class="col-6">
                <div class="border rounded p-3">
                  <p class="text-muted mb-1 font-size-12"><i class="ri-team-line me-1"></i>Membros</p>
                  <h4 class="mb-0">{{ dep.membersCount ?? 0 }}</h4>
                </div>
              </div>
              <div class="col-6">
                <div class="border rounded p-3">
                  <p class="text-muted mb-1 font-size-12"><i class="ri-message-3-line me-1"></i>Conversas ativas</p>
                  <h4 class="mb-0">{{ dep.openConversations ?? 0 }}</h4>
                </div>
              </div>
              <div class="col-12">
                <div class="border rounded px-3 py-2 d-flex align-items-center gap-2">
                  <i class="ri-chat-history-line text-primary"></i>
                  <span class="font-size-13"><span class="text-muted">Atendimento:</span> <strong>{{ sessionLabel(dep) }}</strong></span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="showModal" class="modal fade show" tabindex="-1" style="display:block; background:rgba(0,0,0,.4);">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">{{ editing ? 'Editar departamento' : 'Novo departamento' }}</h5>
            <button type="button" class="btn-close" @click="showModal=false"></button>
          </div>
          <div class="modal-body">
            <div v-if="error" class="alert alert-danger py-2">{{ error }}</div>
            <div class="mb-3">
              <label class="form-label">Nome</label>
              <input v-model="form.name" type="text" class="form-control" placeholder="Ex: Comercial">
            </div>
            <div class="mb-3">
              <label class="form-label">Descrição</label>
              <input v-model="form.description" type="text" class="form-control" placeholder="O que esse departamento faz?">
            </div>
            <div class="mb-3">
              <label class="form-label">Comportamento das conversas deste setor</label>
              <select v-model="form.sessionMode" class="form-select">
                <option value="">Padrão do sistema (reabrir em 2h)</option>
                <option value="unique">Conversa única</option>
                <option value="reopen_2h">Reabrir em X horas</option>
                <option value="continuous">Contínua</option>
              </select>
              <div class="form-text">
                Única: conversa fechada nunca reabre. Contínua: sempre a mesma conversa.
                Reabrir em Xh: dentro da janela continua; depois, conversa nova.
              </div>
            </div>
            <div class="mb-3" v-if="form.sessionMode === 'reopen_2h'">
              <label class="form-label">Janela para reabrir (horas)</label>
              <input v-model="form.reopenAfterHours" type="number" min="0" step="0.5" class="form-control" placeholder="2">
            </div>
            <div>
              <label class="form-label d-block">Cor</label>
              <div class="d-flex flex-wrap gap-2 align-items-center">
                <button v-for="c in colors" :key="c" type="button" @click="form.color=c" class="rounded-circle border-0" :style="{width:'28px',height:'28px',backgroundColor:c, outline: form.color===c ? '2px solid #333' : 'none', outlineOffset:'2px'}"></button>
                <input v-model="form.color" type="color" class="form-control form-control-color ms-2" style="width:40px;">
              </div>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-link" @click="showModal=false">Cancelar</button>
            <button type="button" class="btn btn-primary" :disabled="saving" @click="save">
              <span v-if="saving" class="spinner-border spinner-border-sm me-1"></span>
              {{ editing ? 'Salvar alterações' : 'Criar departamento' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
