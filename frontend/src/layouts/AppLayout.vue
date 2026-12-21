<script setup>
import { computed, ref, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import { useRoute, useRouter, RouterLink, RouterView } from 'vue-router';
import { useAuth } from '../stores/auth';
import api from '../services/api';
import { fetchAlertSettings, playAlertSound } from '../services/alertSettings';

const route = useRoute();
const router = useRouter();
const { state, logout } = useAuth();

const theme = ref(localStorage.getItem('chatzap_theme') || 'light');

const navItems = [
  { to: '/dashboard', label: 'Dashboard', icon: 'ri-dashboard-line' },
  { to: '/conversations', label: 'Atendimentos', icon: 'ri-message-3-line' },
  { to: '/contacts', label: 'Contatos', icon: 'ri-contacts-book-2-line' },
  { to: '/reports', label: 'Relatórios', icon: 'ri-bar-chart-line' },
  { to: '/settings', label: 'Configurações', icon: 'ri-settings-2-line' },
  // Recursos: página única com abas (Tags, Respostas, Assuntos, Macros...)
  { to: '/resources', label: 'Recursos', icon: 'ri-apps-2-line' },
];

function isActive(path) {
  return route.path.startsWith(path);
}

function handleLogout() {
  logout();
  router.push('/login');
}

function toggleTheme() {
  theme.value = theme.value === 'light' ? 'dark' : 'light';
  document.body.setAttribute('data-bs-theme', theme.value);
  localStorage.setItem('chatzap_theme', theme.value);
}

document.body.setAttribute('data-bs-theme', theme.value);

function initTooltips() {
  const bs = window.bootstrap;
  if (!bs?.Tooltip) return;
  document.querySelectorAll('[data-bs-toggle="tooltip"]').forEach((el) => {
    const existing = bs.Tooltip.getInstance(el);
    if (existing) existing.dispose();
    new bs.Tooltip(el, { trigger: 'hover', placement: 'top', fallbackPlacements: ['top'] });
  });
}

// Som de alerta fora da tela de Atendimentos: compara não lidas a cada 20s.
// (Dentro de /conversations, a própria tela faz a detecção e toca o som.)
let alertPollTimer = null;
let alertPolling = false;
let alertBaselineReady = false;
let prevUnreadById = new Map();
async function pollUnreadForSound() {
  if (alertPolling || document.hidden) return;
  if (route.path.startsWith('/conversations')) {
    prevUnreadById = new Map();
    alertBaselineReady = false;
    return;
  }
  alertPolling = true;
  try {
    const { data } = await api.get('/conversations');
    const list = Array.isArray(data) ? data : [];
    if (alertBaselineReady) {
      let increased = false;
      for (const c of list) {
        const before = prevUnreadById.get(c.id);
        if (before !== undefined && (c.unread || 0) > before) increased = true;
        if (before === undefined && (c.unread || 0) > 0) increased = true;
      }
      if (increased) playAlertSound();
    }
    totalUnread.value = list.reduce((sum, c) => sum + (c.unread || 0), 0);
    prevUnreadById = new Map(list.map((c) => [c.id, c.unread || 0]));
    alertBaselineReady = true;
  } catch { /* tenta de novo no próximo ciclo */ }
  finally {
    alertPolling = false;
  }
}

// Tempo real (SSE) + selo de não lidas + título piscando + notificação do navegador
const totalUnread = ref(0);
const originalTitle = document.title;
let realtimeSource = null;
let titleFlashTimer = null;

async function refreshUnreadTotal() {
  try {
    const { data } = await api.get('/conversations');
    totalUnread.value = (Array.isArray(data) ? data : []).reduce((sum, c) => sum + (c.unread || 0), 0);
  } catch { /* fires no próximo evento/polling */ }
}
function startTitleFlash() {
  if (titleFlashTimer) return;
  let on = false;
  titleFlashTimer = setInterval(() => {
    on = !on;
    document.title = on ? `(${totalUnread.value}) Nova mensagem — ${originalTitle}` : originalTitle;
  }, 1000);
}
function stopTitleFlash() {
  if (titleFlashTimer) { clearInterval(titleFlashTimer); titleFlashTimer = null; }
  document.title = originalTitle;
}
function onVisibilityChange() {
  if (!document.hidden) stopTitleFlash();
}
function handleRealtimeEvent(evt) {
  window.dispatchEvent(new CustomEvent('chatzap-realtime', { detail: evt }));
  if (evt.type !== 'message.created' || !evt.conversationId) return;
  refreshUnreadTotal();
  if (evt.sender !== 'contact') return;
  playAlertSound();
  const currentConvId = route.path.startsWith('/conversations/') ? route.path.split('/')[2] : null;
  if (currentConvId === evt.conversationId) return;
  if (document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      const n = new Notification('Nova mensagem no ChatZap', {
        body: 'Uma nova mensagem chegou. Clique para abrir o atendimento.',
        tag: 'chatzap-' + evt.conversationId,
      });
      n.onclick = () => { window.focus(); router.push('/conversations/' + evt.conversationId); n.close(); };
    } catch { /* sem permissão/contexto */ }
  }
  startTitleFlash();
}
function disconnectRealtime() {
  if (realtimeSource) {
    try { realtimeSource.close(); } catch { /* já fechou */ }
    realtimeSource = null;
  }
}
function connectRealtime() {
  disconnectRealtime();
  const token = localStorage.getItem('chatzap_token') || '';
  if (!token) return;
  try {
    realtimeSource = new EventSource(`/api/conversations/events/stream?token=${encodeURIComponent(token)}`);
    realtimeSource.onmessage = (e) => {
      try { handleRealtimeEvent(JSON.parse(e.data)); } catch { /* heartbeat/evento sem JSON */ }
    };
  } catch { /* polling continua como reserva */ }
}

onMounted(async () => {
  fetchAlertSettings();
  refreshUnreadTotal();
  connectRealtime();
  document.addEventListener('visibilitychange', onVisibilityChange);
  pollUnreadForSound();
  alertPollTimer = setInterval(pollUnreadForSound, 20000);
  await nextTick();
  initTooltips();
});

onBeforeUnmount(() => {
  if (alertPollTimer) clearInterval(alertPollTimer);
  disconnectRealtime();
  stopTitleFlash();
  document.removeEventListener('visibilitychange', onVisibilityChange);
});

watch(() => route.path, async () => {
  stopTitleFlash();
  refreshUnreadTotal();
  await nextTick();
  initTooltips();
});

const initials = computed(() => {
  const name = state.user?.name || 'U';
  return name.split(' ').filter(Boolean).slice(0, 2).map((p) => p[0].toUpperCase()).join('');
});
</script>

<template>
  <div class="layout-wrapper d-lg-flex">
    <!-- Side Menu (Chatvia) -->
    <div class="side-menu flex-lg-column me-lg-1 ms-lg-0">
      <div class="navbar-brand-box">
        <RouterLink to="/dashboard" class="logo logo-dark">
          <span class="logo-sm">
            <img src="/assets/images/logo.svg" alt="logo" height="30">
          </span>
        </RouterLink>
        <RouterLink to="/dashboard" class="logo logo-light">
          <span class="logo-sm">
            <img src="/assets/images/logo.svg" alt="logo" height="30">
          </span>
        </RouterLink>
      </div>

      <div class="flex-lg-column my-auto">
        <ul class="nav nav-pills side-menu-nav justify-content-center" role="tablist">
          <li
            v-for="item in navItems"
            :key="item.to"
            class="nav-item"
            data-bs-toggle="tooltip"
            data-bs-placement="top"
            data-bs-trigger="hover"
            :data-bs-title="item.label"
          >
            <RouterLink
              :to="item.to"
              class="nav-link"
              :class="{ active: isActive(item.to) }"
            >
              <i :class="item.icon"></i>
              <span v-if="item.soon" class="soon-dot" title="Em breve"></span>
              <span v-if="item.to === '/conversations' && totalUnread > 0" class="menu-unread-badge" :title="totalUnread + ' conversa(s) com não lidas'">{{ totalUnread > 99 ? '99+' : totalUnread }}</span>
            </RouterLink>
          </li>

          <li class="nav-item" data-bs-toggle="tooltip" data-bs-placement="top" data-bs-trigger="hover" data-bs-title="Modo escuro / claro">
            <a class="nav-link" href="#" @click.prevent="toggleTheme">
              <i :class="theme === 'light' ? 'ri-moon-line' : 'ri-sun-line'"></i>
            </a>
          </li>
        </ul>
      </div>

      <div class="flex-lg-column d-none d-lg-block">
        <ul class="nav side-menu-nav justify-content-center">
          <li class="nav-item" data-bs-toggle="tooltip" data-bs-placement="top" data-bs-trigger="hover" :data-bs-title="state.user?.name || 'Usuário'">
            <a class="nav-link" href="#" @click.prevent>
              <span class="avatar-xs d-inline-block">
                <span class="avatar-title rounded-circle bg-primary-subtle text-primary" style="width:36px;height:36px;display:inline-flex;align-items:center;justify-content:center;font-weight:600;">
                  {{ initials }}
                </span>
              </span>
            </a>
          </li>
          <li class="nav-item" data-bs-toggle="tooltip" data-bs-placement="top" data-bs-trigger="hover" data-bs-title="Sair">
            <a class="nav-link" href="#" @click.prevent="handleLogout">
              <i class="ri-logout-circle-r-line"></i>
            </a>
          </li>
        </ul>
      </div>
    </div>

    <!-- Main content -->
    <div class="chatvia-main w-100">
      <RouterView />
    </div>
  </div>
</template>

<style scoped>
.chatvia-main {
  min-width: 0;
  height: 100vh;
  overflow-y: auto;
  background: var(--bs-sidebar-sub-bg, #f5f7fb);
}
.side-menu-nav .nav-link {
  position: relative;
}
.soon-dot {
  position: absolute;
  top: 7px;
  right: 11px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #ffb020;
}
.menu-unread-badge {
  position: absolute;
  top: 2px;
  right: 6px;
  min-width: 16px;
  height: 16px;
  border-radius: 999px;
  background: #ef4444;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
  padding: 0 4px;
}
</style>
