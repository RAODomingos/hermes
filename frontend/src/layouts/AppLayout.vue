<script setup>
import { computed, ref, onMounted, nextTick, watch } from 'vue';
import { useRoute, useRouter, RouterLink, RouterView } from 'vue-router';
import { useAuth } from '../stores/auth';

const route = useRoute();
const router = useRouter();
const { state, logout } = useAuth();

const theme = ref(localStorage.getItem('chatzap_theme') || 'light');

const navItems = [
  { to: '/dashboard', label: 'Dashboard', icon: 'ri-dashboard-line' },
  { to: '/conversations', label: 'Atendimentos', icon: 'ri-message-3-line' },
  { to: '/reports', label: 'Relatórios', icon: 'ri-bar-chart-line' },
  { to: '/settings', label: 'Configurações', icon: 'ri-settings-2-line' },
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

onMounted(async () => {
  await nextTick();
  initTooltips();
});

watch(() => route.path, async () => {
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
</style>
