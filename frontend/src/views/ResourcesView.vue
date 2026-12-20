<script setup>
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import PlaceholderView from './PlaceholderView.vue';
import TagsView from './TagsView.vue';

// Página "Recursos" (mesmo padrão de abas de Configurações).
// Cada aba é uma funcionalidade: ao implementá-la, troque PlaceholderView pelo módulo real.
const TABS = [
  {
    id: 'tags', label: 'Tags', icon: 'ri-price-tag-3-line',
    description: 'Catálogo central de tags dos clientes, com cores, para organizar e localizar atendimentos rapidamente.',
    planned: ['Cadastro de tags com cor (reutilizando as tags do painel do cliente)', 'Filtro da lista de atendimentos por tag', 'Relatórios por tag'],
  },
  {
    id: 'quick-replies', label: 'Respostas pré-definidas', icon: 'ri-reply-line',
    description: 'Biblioteca de respostas rápidas para inserir no atendimento com poucos cliques ou atalhos.',
    planned: ['Respostas rápidas com título e atalho (ex.: /cumprimento)', 'Variáveis dinâmicas como {nome} e {setor}', 'Inserção pelo composer da conversa'],
  },
  {
    id: 'topics', label: 'Assuntos', icon: 'ri-folder-3-line',
    description: 'Classificação da conversa por assunto/categoria, para entender os motivos de contato dos clientes.',
    planned: ['Catálogo de assuntos por departamento', 'Assunto padrão aplicado ao finalizar a conversa', 'Relatórios por assunto'],
  },
  {
    id: 'macros', label: 'Macros', icon: 'ri-magic-line',
    description: 'Ações encadeadas em um clique: enviar resposta, aplicar tag, transferir e finalizar a conversa.',
    planned: ['Montar macro com resposta + tag + transferência + status', 'Disparar pelo composer ou atalho', 'Macros por departamento ou usuário'],
  },
];

const route = useRoute();
const activeTab = ref(String(route.query.tab || 'tags'));
watch(() => route.query.tab, (t) => { if (t) activeTab.value = String(t); });
const currentTab = computed(() => TABS.find((t) => t.id === activeTab.value) || TABS[0]);
</script>

<template>
  <div class="p-4 p-lg-4">
    <div class="mb-4">
      <h4 class="mb-1">Recursos</h4>
      <p class="text-muted mb-0">Funcionalidades complementares do atendimento.</p>
    </div>

    <div class="card resources-card">
      <div class="card-header">
        <ul class="nav nav-tabs nav-tabs-custom">
          <li v-for="tab in TABS" :key="tab.id" class="nav-item">
            <a class="nav-link" :class="{ active: activeTab === tab.id }" href="#" @click.prevent="activeTab = tab.id"><i :class="tab.icon + ' me-1'"></i> {{ tab.label }}</a>
          </li>
        </ul>
      </div>
      <div class="card-body">
        <TagsView v-if="currentTab.id === 'tags'" />
        <PlaceholderView
          v-else
          :key="currentTab.id"
          :title="currentTab.label"
          :icon="currentTab.icon"
          :description="currentTab.description"
          :planned="currentTab.planned"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Barra de abas integrada ao card: aba ativa é segmento preenchido em toda a altura */
.resources-card > .card-header {
  background: transparent;
  padding: 0 12px;
  border-bottom: 1px solid var(--bs-border-color);
}
.resources-card .nav-tabs-custom {
  border-bottom: 0;
  align-items: stretch;
}
.resources-card .nav-tabs-custom .nav-item {
  flex: 1 1 auto;
  display: flex;
}
.resources-card .nav-tabs-custom .nav-link {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: .8rem 1rem;
  font-weight: 600;
  text-align: center;
  border-radius: 10px 10px 0 0;
}
.resources-card .nav-tabs-custom .nav-item .nav-link:hover:not(.active) {
  background: #fafaff;
}
.resources-card .nav-tabs-custom .nav-item .nav-link.active {
  background: #f7f7ff;
  color: #7269ef;
}
.resources-card .nav-tabs-custom .nav-item .nav-link::after {
  bottom: 0;
  height: 3px;
}
@media (max-width: 575.98px) {
  .resources-card > .card-header {
    padding: 0 8px;
  }
  .resources-card .nav-tabs-custom .nav-item {
    flex: 1 1 40%;
  }
  .resources-card .nav-tabs-custom .nav-link {
    padding: .65rem .55rem;
    font-size: 12px;
  }
}
</style>
