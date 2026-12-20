<script setup>
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuth } from '../stores/auth';

const router = useRouter();
const { login } = useAuth();

const email = ref('admin@chatzap.com');
const password = ref('123456');
const showPassword = ref(false);
const loading = ref(false);
const error = ref('');

async function handleSubmit() {
  error.value = '';
  loading.value = true;
  try {
    await login(email.value, password.value);
    router.push('/dashboard');
  } catch (err) {
    error.value = err.response?.data?.error || 'Não foi possível entrar. Tente novamente.';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <div class="login-shell">
      <div class="login-brand">
        <div class="brand-mark">
          <i class="ri-chat-smile-2-fill"></i>
        </div>
        <div>
          <div class="brand-name">ChatZap</div>
          <div class="brand-sub">CRM de atendimento</div>
        </div>
      </div>

      <div class="login-card">
        <div class="login-card-head">
          <p class="eyebrow">Acesso seguro</p>
          <h1>Entrar na sua conta</h1>
          <p class="lead">Gerencie conversas, contatos e equipe em um só lugar.</p>
        </div>

        <div v-if="error" class="login-alert" role="alert">
          <i class="ri-error-warning-line"></i>
          <span>{{ error }}</span>
        </div>

        <form class="login-form" @submit.prevent="handleSubmit">
          <div class="field">
            <label class="field-label" for="login-email">E-mail</label>
            <div class="field-input" :class="{ 'is-disabled': loading }">
              <i class="ri-mail-line"></i>
              <input
                id="login-email"
                v-model="email"
                type="email"
                class="field-control"
                placeholder="voce@empresa.com"
                autocomplete="email"
                required
              >
            </div>
          </div>

          <div class="field">
            <div class="field-label-row">
              <label class="field-label" for="login-password">Senha</label>
            </div>
            <div class="field-input" :class="{ 'is-disabled': loading }">
              <i class="ri-lock-2-line"></i>
              <input
                id="login-password"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                class="field-control"
                placeholder="Digite sua senha"
                autocomplete="current-password"
                required
              >
              <button
                type="button"
                class="toggle-password"
                :aria-label="showPassword ? 'Ocultar senha' : 'Mostrar senha'"
                @click="showPassword = !showPassword"
              >
                <i :class="showPassword ? 'ri-eye-off-line' : 'ri-eye-line'"></i>
              </button>
            </div>
          </div>

          <button class="submit-btn" type="submit" :disabled="loading">
            <span v-if="loading" class="spinner-border spinner-border-sm" aria-hidden="true"></span>
            <span>{{ loading ? 'Entrando...' : 'Entrar' }}</span>
            <i v-if="!loading" class="ri-arrow-right-line"></i>
          </button>
        </form>

        <div class="demo-box">
          <span class="demo-label">Demo</span>
          <span class="demo-value">admin@chatzap.com</span>
          <span class="demo-sep">·</span>
          <span class="demo-value">123456</span>
        </div>
      </div>

      <p class="login-footer">© 2026 ChatZap</p>
    </div>

    <div class="login-bg" aria-hidden="true">
      <span class="blob blob-a"></span>
      <span class="blob blob-b"></span>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 20px;
  background: #f6f7fb;
  position: relative;
  overflow: hidden;
  font-family: "Inter", "Segoe UI", system-ui, -apple-system, sans-serif;
}
.login-bg {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.blob {
  position: absolute;
  border-radius: 999px;
  filter: blur(2px);
}
.blob-a {
  width: 420px;
  height: 420px;
  top: -120px;
  right: -80px;
  background: radial-gradient(circle at 30% 30%, #dfe2ff 0%, #eef0ff 60%, transparent 100%);
}
.blob-b {
  width: 360px;
  height: 360px;
  bottom: -100px;
  left: -60px;
  background: radial-gradient(circle at 30% 30%, #d9f3ee 0%, #eefaf7 60%, transparent 100%);
}

.login-shell {
  width: 100%;
  max-width: 460px;
  position: relative;
  z-index: 1;
}
.login-brand {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-bottom: 28px;
  justify-content: center;
}
.brand-mark {
  width: 48px;
  height: 48px;
  border-radius: 14px;
  background: linear-gradient(135deg, #7269ef 0%, #5b53d6 100%);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 24px;
  box-shadow: 0 10px 24px rgba(114, 105, 239, 0.28);
}
.brand-name {
  font-size: 24px;
  font-weight: 700;
  color: #1f2a37;
  line-height: 1.1;
  letter-spacing: -0.02em;
}
.brand-sub {
  font-size: 13px;
  color: #7b8794;
  margin-top: 3px;
}

.login-card {
  background: #ffffff;
  border: 1px solid #eceef3;
  border-radius: 24px;
  padding: 36px 32px 28px;
  box-shadow: 0 12px 40px rgba(31, 42, 55, 0.06);
}
.login-card-head {
  margin-bottom: 28px;
}
.eyebrow {
  display: inline-block;
  margin: 0 0 14px;
  padding: 6px 12px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #7269ef;
  background: #f3f2ff;
  border-radius: 999px;
}
.login-card-head h1 {
  margin: 0;
  font-size: 30px;
  line-height: 1.2;
  font-weight: 700;
  color: #1f2a37;
  letter-spacing: -0.02em;
}
.lead {
  margin: 10px 0 0;
  font-size: 15px;
  line-height: 1.6;
  color: #6b7280;
}

.login-alert {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  margin-bottom: 20px;
  border-radius: 12px;
  background: #fff5f5;
  border: 1px solid #fed7d7;
  color: #c53030;
  font-size: 14px;
  line-height: 1.5;
}
.login-alert i {
  font-size: 18px;
  line-height: 1;
  margin-top: 1px;
  flex-shrink: 0;
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 18px;
}
.field-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.field-label {
  display: inline-block;
  margin-bottom: 8px;
  font-size: 14px;
  font-weight: 600;
  color: #344054;
}
.field-input {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 52px;
  padding: 0 16px;
  background: #fbfbfd;
  border: 1px solid #d9dee7;
  border-radius: 14px;
  transition: border-color 0.18s ease, box-shadow 0.18s ease, background-color 0.18s ease;
}
.field-input:focus-within {
  background: #fff;
  border-color: #7269ef;
  box-shadow: 0 0 0 4px rgba(114, 105, 239, 0.10);
}
.field-input.is-disabled {
  opacity: 0.75;
}
.field-input > i {
  color: #8a94a6;
  font-size: 18px;
  flex-shrink: 0;
}
.field-control {
  flex: 1;
  min-width: 0;
  width: 100%;
  border: 0;
  outline: 0;
  background: transparent;
  padding: 14px 0;
  font-size: 15px;
  color: #1f2a37;
}
.field-control::placeholder {
  color: #a0a8b5;
}
.toggle-password {
  border: 0;
  background: transparent;
  color: #7b8794;
  padding: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex-shrink: 0;
}
.toggle-password:hover {
  color: #7269ef;
}

.submit-btn {
  margin-top: 8px;
  min-height: 52px;
  border: 0;
  border-radius: 14px;
  background: #7269ef;
  color: #fff;
  font-size: 15px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  cursor: pointer;
  transition: background-color 0.18s ease, transform 0.06s ease, box-shadow 0.18s ease;
  box-shadow: 0 8px 20px rgba(114, 105, 239, 0.22);
}
.submit-btn:hover:not(:disabled) {
  background: #655ce0;
}
.submit-btn:active:not(:disabled) {
  transform: translateY(1px);
}
.submit-btn:disabled {
  opacity: 0.78;
  cursor: default;
}

.demo-box {
  margin-top: 24px;
  padding: 14px 16px;
  background: #f8f9fc;
  border: 1px solid #eef0f4;
  border-radius: 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
}
.demo-label {
  font-weight: 700;
  color: #5b6572;
}
.demo-value {
  color: #6b7280;
}
.demo-sep {
  color: #b7bfca;
}

.login-footer {
  margin: 22px 0 0;
  text-align: center;
  font-size: 13px;
  color: #8a94a6;
}

@media (max-width: 520px) {
  .login-card {
    padding: 28px 20px 22px;
    border-radius: 20px;
  }
  .login-card-head h1 {
    font-size: 26px;
  }
  .demo-box {
    gap: 6px;
  }
}
</style>
