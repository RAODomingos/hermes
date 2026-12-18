<script setup>
import { onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import api from '../services/api';

const router = useRouter();
const loading = ref(true);
const summary = ref(null);
const volume = ref([]);
const recent = ref([]);
const byDept = ref([]);

async function load() {
  loading.value = true;
  try {
    const [s, v, c, d] = await Promise.all([
      api.get('/reports/summary'),
      api.get('/reports/volume?days=7'),
      api.get('/conversations'),
      api.get('/reports/by-department'),
    ]);
    summary.value = s.data;
    volume.value = v.data;
    recent.value = c.data.slice(0, 5);
    byDept.value = d.data;
  } finally {
    loading.value = false;
  }
}
function maxVolume() { return Math.max(...volume.value.map((v) => Math.max(v.messages, v.conversations)), 1); }
function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}
function statusLabel(status) { return { open: 'Aberto', pending: 'Pendente', closed: 'Fechado' }[status] || status; }
function statusClass(status) { return { open: 'crm-badge-open', pending: 'crm-badge-pending', closed: 'crm-badge-closed' }[status] || 'crm-badge-closed'; }
function initials(name) { return (name || '?').split(' ').filter(Boolean).slice(0,2).map(p=>p[0].toUpperCase()).join(''); }

onMounted(load);
</script>

<template>
  <div class="p-4 p-lg-4">
    <div class="d-flex align-items-center justify-content-end mb-4">
      <button class="btn btn-primary" @click="router.push('/conversations')">
        Ver atendimentos <i class="ri-arrow-right-line ms-1"></i>
      </button>
    </div>

    <div v-if="loading" class="text-center py-5">
      <div class="spinner-border text-primary" role="status"></div>
    </div>

    <template v-else-if="summary">
      <div class="row">
        <div class="col-md-6 col-xl-3">
          <div class="card">
            <div class="card-body">
              <div class="d-flex align-items-center">
                <div class="flex-grow-1">
                  <p class="text-muted mb-2">Conversas abertas</p>
                  <h4 class="mb-0">{{ summary.open }}</h4>
                  <p class="text-muted mb-0 mt-2 font-size-12">{{ summary.todayConversations }} novas hoje</p>
                </div>
                <div class="avatar-sm">
                  <span class="avatar-title bg-primary-subtle text-primary rounded-circle font-size-20" style="width:48px;height:48px;display:inline-flex;align-items:center;justify-content:center;">
                    <i class="ri-message-3-line"></i>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-6 col-xl-3">
          <div class="card">
            <div class="card-body">
              <div class="d-flex align-items-center">
                <div class="flex-grow-1">
                  <p class="text-muted mb-2">Pendentes</p>
                  <h4 class="mb-0">{{ summary.pending }}</h4>
                  <p class="text-muted mb-0 mt-2 font-size-12">Aguardando retorno</p>
                </div>
                <div class="avatar-sm">
                  <span class="avatar-title bg-warning-subtle text-warning rounded-circle font-size-20" style="width:48px;height:48px;display:inline-flex;align-items:center;justify-content:center;">
                    <i class="ri-time-line"></i>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-6 col-xl-3">
          <div class="card">
            <div class="card-body">
              <div class="d-flex align-items-center">
                <div class="flex-grow-1">
                  <p class="text-muted mb-2">Finalizadas</p>
                  <h4 class="mb-0">{{ summary.closed }}</h4>
                  <p class="text-muted mb-0 mt-2 font-size-12">Total resolvido</p>
                </div>
                <div class="avatar-sm">
                  <span class="avatar-title bg-success-subtle text-success rounded-circle font-size-20" style="width:48px;height:48px;display:inline-flex;align-items:center;justify-content:center;">
                    <i class="ri-checkbox-circle-line"></i>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div class="col-md-6 col-xl-3">
          <div class="card">
            <div class="card-body">
              <div class="d-flex align-items-center">
                <div class="flex-grow-1">
                  <p class="text-muted mb-2">Mensagens hoje</p>
                  <h4 class="mb-0">{{ summary.todayMessages }}</h4>
                  <p class="text-muted mb-0 mt-2 font-size-12">{{ summary.agents }} agentes ativos</p>
                </div>
                <div class="avatar-sm">
                  <span class="avatar-title bg-info-subtle text-info rounded-circle font-size-20" style="width:48px;height:48px;display:inline-flex;align-items:center;justify-content:center;">
                    <i class="ri-bar-chart-line"></i>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="row">
        <div class="col-xl-8">
          <div class="card">
            <div class="card-body">
              <div class="d-flex align-items-center justify-content-between mb-4">
                <div>
                  <h5 class="card-title mb-1">Volume de atendimento</h5>
                  <p class="text-muted mb-0 font-size-13">Mensagens e novas conversas nos últimos 7 dias</p>
                </div>
                <div class="d-flex gap-3 font-size-12 text-muted">
                  <span><span class="d-inline-block rounded-circle me-1" style="width:8px;height:8px;background:#7269ef;"></span>Mensagens</span>
                  <span><span class="d-inline-block rounded-circle me-1" style="width:8px;height:8px;background:#7a7f9a;"></span>Conversas</span>
                </div>
              </div>
              <div class="d-flex align-items-end gap-2" style="height:240px;">
                <div v-for="(d, i) in volume" :key="i" class="flex-fill d-flex flex-column align-items-center">
                  <div class="w-100 d-flex align-items-end justify-content-center gap-1" style="height:200px;">
                    <div style="width:14px;background:#7269ef;border-radius:3px 3px 0 0;" :style="{height: Math.max((d.messages / maxVolume()) * 100, 4) + '%'}" :title="d.messages + ' mensagens'"></div>
                    <div style="width:14px;background:#c7c4f7;border-radius:3px 3px 0 0;" :style="{height: Math.max((d.conversations / maxVolume()) * 100, 4) + '%'}" :title="d.conversations + ' conversas'"></div>
                  </div>
                  <small class="text-muted mt-2" style="font-size:11px;">{{ d.date }}</small>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="col-xl-4">
          <div class="card">
            <div class="card-body">
              <h5 class="card-title mb-1">Por departamento</h5>
              <p class="text-muted font-size-13 mb-4">Distribuição das conversas</p>
              <div v-for="d in byDept" :key="d.id || 'none'" class="mb-4">
                <div class="d-flex justify-content-between mb-1">
                  <span class="font-size-14"><span class="d-inline-block rounded-circle me-2" style="width:8px;height:8px;" :style="{backgroundColor:d.color}"></span>{{ d.name }}</span>
                  <span class="text-muted font-size-12">{{ d.total }} total</span>
                </div>
                <div class="progress" style="height:6px;">
                  <div class="progress-bar" :style="{width: (summary.total ? (d.total/summary.total)*100 : 0) + '%', backgroundColor:d.color}"></div>
                </div>
                <div class="d-flex gap-3 mt-1 text-muted" style="font-size:11px;">
                  <span>{{ d.open }} abertas</span>
                  <span>{{ d.pending }} pendentes</span>
                  <span>{{ d.closed }} fechadas</span>
                </div>
              </div>
              <div v-if="byDept.length === 0" class="text-center text-muted py-4">Nenhum departamento cadastrado.</div>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="card-body">
          <div class="d-flex align-items-center justify-content-between mb-3">
            <div>
              <h5 class="card-title mb-1">Conversas recentes</h5>
              <p class="text-muted mb-0 font-size-13">Últimas interações recebidas no WhatsApp</p>
            </div>
            <button class="btn btn-link btn-sm" @click="router.push('/conversations')">Ver todas</button>
          </div>
          <div class="table-responsive">
            <table class="table table-hover crm-table mb-0">
              <thead class="table-light">
                <tr>
                  <th>Contato</th>
                  <th>Departamento</th>
                  <th>Última mensagem</th>
                  <th>Status</th>
                  <th class="text-end">Horário</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in recent" :key="c.id" style="cursor:pointer;" @click="router.push('/conversations/' + c.id)">
                  <td>
                    <div class="d-flex align-items-center">
                      <div class="avatar-xs me-3">
                        <span class="avatar-title rounded-circle bg-primary-subtle text-primary">{{ initials(c.contactName) }}</span>
                      </div>
                      <div>
                        <h6 class="mb-0 font-size-14">{{ c.contactName }}</h6>
                        <small class="text-muted">{{ c.contactPhone }}</small>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span v-if="c.departmentName"><span class="d-inline-block rounded-circle me-2" style="width:8px;height:8px;" :style="{backgroundColor:c.departmentColor || '#7269ef'}"></span>{{ c.departmentName }}</span>
                    <span v-else class="text-muted">—</span>
                  </td>
                  <td class="text-muted" style="max-width:260px;"><div class="text-truncate">{{ c.lastMessage || '—' }}</div></td>
                  <td><span class="badge" :class="statusClass(c.status)">{{ statusLabel(c.status) }}</span></td>
                  <td class="text-end text-muted">{{ fmtTime(c.lastMessageAt) }}</td>
                </tr>
                <tr v-if="recent.length === 0">
                  <td colspan="5" class="text-center text-muted py-4">Nenhuma conversa ainda.</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
