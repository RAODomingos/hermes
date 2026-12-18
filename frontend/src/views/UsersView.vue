<script setup>
import { onMounted, ref } from 'vue';
import api from '../services/api';
import { useAuth } from '../stores/auth';

const { state } = useAuth();
const loading = ref(true);
const users = ref([]);
const departments = ref([]);
const showModal = ref(false);
const saving = ref(false);
const error = ref('');
const editing = ref(null);
const form = ref({ name: '', email: '', password: '', role: 'agent', departmentId: '', active: true });
const isAdmin = () => state.user?.role === 'admin';
function initials(name){ return (name||'?').split(' ').filter(Boolean).slice(0,2).map(p=>p[0].toUpperCase()).join(''); }
function openCreate(){ editing.value=null; form.value={name:'',email:'',password:'',role:'agent',departmentId:'',active:true}; error.value=''; showModal.value=true; }
function openEdit(u){ editing.value=u; form.value={name:u.name,email:u.email,password:'',role:u.role,departmentId:u.departmentId||'',active:u.active}; error.value=''; showModal.value=true; }
async function load(){ loading.value=true; try{ const [u,d]=await Promise.all([api.get('/users'), api.get('/departments')]); users.value=u.data; departments.value=d.data; } finally{ loading.value=false; } }
async function save(){
  error.value='';
  if(!form.value.name.trim()||!form.value.email.trim()){ error.value='Nome e e-mail são obrigatórios.'; return; }
  if(!editing.value && !form.value.password){ error.value='A senha é obrigatória para novos usuários.'; return; }
  saving.value=true;
  try{
    const payload={...form.value, departmentId: form.value.departmentId || null};
    if(!payload.password) delete payload.password;
    if(editing.value) await api.put(`/users/${editing.value.id}`, payload);
    else await api.post('/users', payload);
    showModal.value=false; await load();
  }catch(err){ error.value = err.response?.data?.error || 'Erro ao salvar usuário.'; }
  finally{ saving.value=false; }
}
async function removeUser(u){
  if(!confirm(`Excluir o usuário "${u.name}"?`)) return;
  try{ await api.delete(`/users/${u.id}`); await load(); } catch(err){ alert(err.response?.data?.error || 'Erro ao excluir usuário.'); }
}
onMounted(load);
</script>

<template>
  <div class="p-4 p-lg-4">
    <div class="d-flex align-items-center justify-content-end mb-4">
      <button v-if="isAdmin()" class="btn btn-primary" @click="openCreate"><i class="ri-add-line me-1"></i>Novo usuário</button>
    </div>

    <div class="card">
      <div class="card-body">
        <div class="mb-4">
          <h5 class="card-title mb-1">Membros da equipe</h5>
          <p class="text-muted mb-0 font-size-13">{{ users.length }} usuário(s) cadastrado(s)</p>
        </div>

        <div v-if="loading" class="text-center py-5"><div class="spinner-border text-primary"></div></div>
        <div v-else class="table-responsive">
          <table class="table table-hover align-middle crm-table mb-0">
            <thead class="table-light">
              <tr>
                <th>Usuário</th>
                <th>Função</th>
                <th>Departamento</th>
                <th>Status</th>
                <th v-if="isAdmin()" class="text-end">Ações</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="u in users" :key="u.id">
                <td>
                  <div class="d-flex align-items-center">
                    <div class="avatar-xs me-3">
                      <span class="avatar-title rounded-circle bg-primary-subtle text-primary">{{ initials(u.name) }}</span>
                    </div>
                    <div>
                      <h6 class="mb-0 font-size-14">{{ u.name }} <small v-if="u.id === state.user?.id" class="text-muted">(você)</small></h6>
                      <small class="text-muted">{{ u.email }}</small>
                    </div>
                  </div>
                </td>
                <td>
                  <span class="badge" :class="u.role === 'admin' ? 'bg-primary-subtle text-primary' : 'bg-light text-body'">
                    {{ u.role === 'admin' ? 'Administrador' : 'Atendente' }}
                  </span>
                </td>
                <td class="text-muted">{{ u.departmentName || '—' }}</td>
                <td>
                  <span class="d-inline-flex align-items-center gap-2">
                    <span class="rounded-circle d-inline-block" :style="{width:'8px',height:'8px',backgroundColor: u.active ? '#06d6a0' : '#ced4da'}"></span>
                    <span :class="u.active ? 'text-success' : 'text-muted'">{{ u.active ? 'Ativo' : 'Inativo' }}</span>
                  </span>
                </td>
                <td v-if="isAdmin()" class="text-end">
                  <button class="btn btn-link text-muted p-1" @click="openEdit(u)" title="Editar"><i class="ri-pencil-line"></i></button>
                  <button class="btn btn-link text-danger p-1" @click="removeUser(u)" title="Excluir" :disabled="u.id === state.user?.id"><i class="ri-delete-bin-line"></i></button>
                </td>
              </tr>
              <tr v-if="users.length === 0">
                <td colspan="5" class="text-center text-muted py-4">Nenhum usuário cadastrado.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div v-if="showModal" class="modal fade show" tabindex="-1" style="display:block; background:rgba(0,0,0,.4);">
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content">
          <div class="modal-header">
            <h5 class="modal-title">{{ editing ? 'Editar usuário' : 'Novo usuário' }}</h5>
            <button type="button" class="btn-close" @click="showModal=false"></button>
          </div>
          <div class="modal-body">
            <div v-if="error" class="alert alert-danger py-2">{{ error }}</div>
            <div class="mb-3">
              <label class="form-label">Nome</label>
              <input v-model="form.name" type="text" class="form-control" placeholder="Nome completo">
            </div>
            <div class="mb-3">
              <label class="form-label">E-mail</label>
              <input v-model="form.email" type="email" class="form-control" placeholder="email@empresa.com">
            </div>
            <div class="mb-3">
              <label class="form-label">Senha {{ editing ? '(deixe em branco para manter)' : '' }}</label>
              <input v-model="form.password" type="password" class="form-control" placeholder="••••••••">
            </div>
            <div class="row">
              <div class="col-md-6 mb-3">
                <label class="form-label">Função</label>
                <select v-model="form.role" class="form-select">
                  <option value="agent">Atendente</option>
                  <option value="admin">Administrador</option>
                </select>
              </div>
              <div class="col-md-6 mb-3">
                <label class="form-label">Departamento</label>
                <select v-model="form.departmentId" class="form-select">
                  <option value="">Nenhum</option>
                  <option v-for="d in departments" :key="d.id" :value="d.id">{{ d.name }}</option>
                </select>
              </div>
            </div>
            <div class="form-check form-switch">
              <input v-model="form.active" class="form-check-input" type="checkbox" id="userActive">
              <label class="form-check-label" for="userActive">Usuário ativo</label>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-link" @click="showModal=false">Cancelar</button>
            <button type="button" class="btn btn-primary" :disabled="saving" @click="save">
              <span v-if="saving" class="spinner-border spinner-border-sm me-1"></span>
              {{ editing ? 'Salvar alterações' : 'Criar usuário' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
