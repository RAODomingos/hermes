import axios from 'axios';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '/api',
});

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('chatzap_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error) => {
    // Só desloga em 401 DA NOSSA sessão (code: 'unauthorized' do backend).
    // Erros de integração (ex.: Orkesio) nunca derrubam o login: viram alerta na tela.
    const status = error.response?.status;
    const code = error.response?.data?.code;
    const url = error.config?.url || '';
    const isWhatsAppSettings = url.includes('/settings/whatsapp');
    const isOurAuthError = code === 'unauthorized' || (status === 401 && !isWhatsAppSettings && !url.includes('/settings/'));
    if (status === 401 && isOurAuthError) {
      const path = window.location.pathname;
      if (path !== '/login') {
        localStorage.removeItem('chatzap_token');
        localStorage.removeItem('chatzap_user');
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export default api;
