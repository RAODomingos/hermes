<script setup>
import { onMounted, ref, computed } from 'vue';
import api from '../services/api';

const loading = ref(true);
const summary = ref(null);
const byDept = ref([]);
const byAgent = ref([]);
const volume = ref([]);
const days = ref(7);

async function load() {
  loading.value = true;
  try {
    const [s, d, a, v] = await Promise.all([
      api.get('/reports/summary'),
      api.get('/reports/by-department'),
      api.get('/reports/by-agent'),
      api.get('/reports/volume', { params: { days: days.value } }),
    ]);
    summary.value = s.data;
    byDept.value = d.data;
    byAgent.value = a.data;
    volume.value = v.data;
  } finally {
    loading.value = false;
  }
}
const maxVolume = computed(() => Math.max(...volume.value.map((v) => Math.max(v.messages, v.conversations)), 1));

function exportCSV() {
  const rows = [
    ['Departamento', 'Total', 'Abertas', 'Pendentes', 'Fechadas'],
    ...byDept.value.map((d) => [d.name, d.total, d.open, d.pending, d.closed]),
  ];
  const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `relatorio-chatzap-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
onMounted(load);
</script>

<template>
  <div class="p-4 p-lg-4">
    <div class="d-flex align-items-center justify-content-end gap-2 mb-4">
      <select v-model="days" @change="load" class="form-select form-select-sm" style="width:auto;">
        <option :value="7">Últimos 7 dias</option>
        <option :value="14">Últimos 14 dias</option>
        <option :value="30">Últimos 30 dias</option>
      </select>
      <button class="btn btn-soft-primary btn-sm" @click="exportCSV"><i class="ri-download-2-line me-1"></i>Exportar CSV</button>
    </div>

    <div v-if="loading" class="text-center py-5"><div class="spinner-border text-primary"></div></div>

    <template v-else-if="summary">
      <div class="row">
        <div class="col-md-6 col-xl-3"><div class="card"><div class="card-body"><p class="text-muted mb-2">Total de conversas</p><h4 class="mb-0">{{ summary.total }}</h4><p class="text-muted mb-0 mt-2 font-size-12">No período completo</p></div></div></div>
        <div class="col-md-6 col-xl-3"><div class="card"><div class="card-body"><p class="text-muted mb-2">Taxa de resolução</p><h4 class="mb-0 text-success">{{ summary.total ? Math.round((summary.closed / summary.total) * 100) : 0 }}%</h4><p class="text-muted mb-0 mt-2 font-size-12">{{ summary.closed }} conversas fechadas</p></div></div></div>
        <div class="col-md-6 col-xl-3"><div class="card"><div class="card-body"><p class="text-muted mb-2">Em atendimento</p><h4 class="mb-0 text-primary">{{ summary.open + summary.pending }}</h4><p class="text-muted mb-0 mt-2 font-size-12">{{ summary.open }} abertas · {{ summary.pending }} pendentes</p></div></div></div>
        <div class="col-md-6 col-xl-3"><div class="card"><div class="card-body"><p class="text-muted mb-2">Mensagens hoje</p><h4 class="mb-0">{{ summary.todayMessages }}</h4><p class="text-muted mb-0 mt-2 font-size-12">{{ summary.todayConversations }} conversas novas hoje</p></div></div></div>
      </div>

      <div class="card">
        <div class="card-body">
          <div class="d-flex align-items-center justify-content-between mb-4">
            <div>
              <h5 class="card-title mb-1">Volume no período</h5>
              <p class="text-muted mb-0 font-size-13">Mensagens e conversas criadas por dia</p>
            </div>
            <div class="d-flex gap-3 font-size-12 text-muted">
              <span><span class="d-inline-block rounded-circle me-1" style="width:8px;height:8px;background:#7269ef;"></span>Mensagens</span>
              <span><span class="d-inline-block rounded-circle me-1" style="width:8px;height:8px;background:#c7c4f7;"></span>Conversas</span>
            </div>
          </div>
          <div class="d-flex align-items-end gap-2" style="height:260px;">
            <div v-for="(d, i) in volume" :key="i" class="flex-fill d-flex flex-column align-items-center">
              <div class="w-100 d-flex align-items-end justify-content-center gap-1" style="height:220px;">
                <div style="width:16px;background:#7269ef;border-radius:3px 3px 0 0;" :style="{height: Math.max((d.messages / maxVolume) * 100, 4) + '%'}" :title="d.messages + ' msg'"></div>
                <div style="width:16px;background:#c7c4f7;border-radius:3px 3px 0 0;" :style="{height: Math.max((d.conversations / maxVolume) * 100, 4) + '%'}" :title="d.conversations + ' conv'"></div>
              </div>
              <small class="text-muted mt-2" style="font-size:11px;">{{ d.date }}</small>
            </div>
          </div>
        </div>
      </div>

      <div class="row">
        <div class="col-xl-6">
          <div class="card">
            <div class="card-body">
              <h5 class="card-title mb-1">Desempenho por departamento</h5>
              <p class="text-muted font-size-13 mb-3">Volume e status por área</p>
              <div class="table-responsive">
                <table class="table table-hover crm-table mb-0">
                  <thead class="table-light"><tr><th>Departamento</th><th class="text-center">Total</th><th class="text-center">Abertas</th><th class="text-center">Pendentes</th><th class="text-center">Fechadas</th></tr></thead>
                  <tbody>
                    <tr v-for="d in byDept" :key="d.id || 'none'">
                      <td><span class="d-inline-block rounded-circle me-2" style="width:8px;height:8px;" :style="{backgroundColor:d.color}"></span>{{ d.name }}</td>
                      <td class="text-center fw-semibold">{{ d.total }}</td>
                      <td class="text-center"><span class="badge crm-badge-open">{{ d.open }}</span></td>
                      <td class="text-center"><span class="badge crm-badge-pending">{{ d.pending }}</span></td>
                      <td class="text-center"><span class="badge crm-badge-closed">{{ d.closed }}</span></td>
                    </tr>
                    <tr v-if="byDept.length===0"><td colspan="5" class="text-center text-muted py-4">Sem dados.</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
        <div class="col-xl-6">
          <div class="card">
            <div class="card-body">
              <h5 class="card-title mb-1">Desempenho por atendente</h5>
              <p class="text-muted font-size-13 mb-3">Conversas atribuídas por membro</p>
              <div class="table-responsive">
                <table class="table table-hover crm-table mb-0">
                  <thead class="table-light"><tr><th>Atendente</th><th class="text-center">Total</th><th class="text-center">Abertas</th><th class="text-center">Pendentes</th><th class="text-center">Fechadas</th></tr></thead>
                  <tbody>
                    <tr v-for="a in byAgent" :key="a.id">
                      <td>
                        <div class="fw-medium">{{ a.name }}</div>
                        <small class="text-muted">{{ a.role === 'admin' ? 'Administrador' : 'Atendente' }}</small>
                      </td>
                      <td class="text-center fw-semibold">{{ a.total }}</td>
                      <td class="text-center"><span class="badge crm-badge-open">{{ a.open }}</span></td>
                      <td class="text-center"><span class="badge crm-badge-pending">{{ a.pending }}</span></td>
                      <td class="text-center"><span class="badge crm-badge-closed">{{ a.closed }}</span></td>
                    </tr>
                    <tr v-if="byAgent.length===0"><td colspan="5" class="text-center text-muted py-4">Sem dados.</td></tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>
