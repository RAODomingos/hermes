import { createRouter, createWebHistory } from 'vue-router';
import { useAuth } from '../stores/auth';

import LoginView from '../views/LoginView.vue';
import AppLayout from '../layouts/AppLayout.vue';
import DashboardView from '../views/DashboardView.vue';
import ConversationsView from '../views/ConversationsView.vue';
import DepartmentsView from '../views/DepartmentsView.vue';
import UsersView from '../views/UsersView.vue';
import ReportsView from '../views/ReportsView.vue';
import SettingsView from '../views/SettingsView.vue';
import ResourcesView from '../views/ResourcesView.vue';
import ContactsView from '../views/ContactsView.vue';

const routes = [
  {
    path: '/login',
    name: 'login',
    component: LoginView,
    meta: { guest: true },
  },
  {
    path: '/',
    component: AppLayout,
    meta: { requiresAuth: true },
    children: [
      { path: '', redirect: '/dashboard' },
      { path: 'dashboard', name: 'dashboard', component: DashboardView },
      { path: 'conversations', name: 'conversations', component: ConversationsView },
      { path: 'conversations/:id', name: 'conversation', component: ConversationsView },
      { path: 'contacts', name: 'contacts', component: ContactsView },
      { path: 'departments', redirect: '/settings?tab=departments' },
      { path: 'users', redirect: '/settings?tab=users' },
      { path: 'reports', name: 'reports', component: ReportsView },
      { path: 'settings', name: 'settings', component: SettingsView },
      // "Recursos": funcionalidades futuras em abas numa página só (padrão de Configurações)
      { path: 'resources', name: 'resources', component: ResourcesView },
      { path: 'tags', redirect: '/resources?tab=tags' },
      { path: 'quick-replies', redirect: '/resources?tab=quick-replies' },
      { path: 'topics', redirect: '/resources?tab=topics' },
      { path: 'macros', redirect: '/resources?tab=macros' },
    ],
  },
  { path: '/:pathMatch(.*)*', redirect: '/dashboard' },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

router.beforeEach((to) => {
  const { state } = useAuth();
  const isLogged = !!state.token;

  if (to.meta.requiresAuth && !isLogged) {
    return { name: 'login' };
  }
  if (to.meta.guest && isLogged) {
    return { name: 'dashboard' };
  }
  return true;
});

export default router;
