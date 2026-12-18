import { reactive } from 'vue';
import api from '../services/api';

const state = reactive({
  user: JSON.parse(localStorage.getItem('chatzap_user') || 'null'),
  token: localStorage.getItem('chatzap_token') || '',
  loading: false,
});

function setSession(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem('chatzap_token', token);
  localStorage.setItem('chatzap_user', JSON.stringify(user));
}

function clearSession() {
  state.token = '';
  state.user = null;
  localStorage.removeItem('chatzap_token');
  localStorage.removeItem('chatzap_user');
}

async function login(email, password) {
  const { data } = await api.post('/auth/login', { email, password });
  setSession(data.token, data.user);
  return data.user;
}

async function fetchMe() {
  if (!state.token) return null;
  try {
    const { data } = await api.get('/auth/me');
    state.user = data.user;
    localStorage.setItem('chatzap_user', JSON.stringify(data.user));
    return data.user;
  } catch {
    clearSession();
    return null;
  }
}

function logout() {
  clearSession();
}

export function useAuth() {
  return { state, login, logout, fetchMe, setSession, clearSession };
}
