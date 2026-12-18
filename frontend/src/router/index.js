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
      { path: 'departments', redirect: '/settings?tab=departments' },
      { path: 'users', redirect: '/settings?tab=users' },
      { path: 'reports', name: 'reports', component: ReportsView },
      { path: 'settings', name: 'settings', component: SettingsView },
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
