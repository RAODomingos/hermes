<script setup>
import { ref } from 'vue';
import { useRouter } from 'vue-router';
import { useAuth } from '../stores/auth';

const router = useRouter();
const { login } = useAuth();

const email = ref('admin@chatzap.com');
const password = ref('123456');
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
  <div class="account-pages my-5 pt-sm-5">
    <div class="container">
      <div class="row justify-content-center">
        <div class="col-md-8 col-lg-6 col-xl-5">
          <div class="text-center mb-4">
            <a href="/" class="auth-logo mb-4 d-block">
              <img src="/assets/images/logo-dark.png" alt="" height="30" class="logo logo-dark">
              <img src="/assets/images/logo-light.png" alt="" height="30" class="logo logo-light">
            </a>
            <h4>Bem-vindo ao ChatZap</h4>
            <p class="text-muted mb-4">Entre para acessar o CRM de atendimento.</p>
          </div>

          <div class="card">
            <div class="card-body p-4">
              <div class="p-3">
                <div v-if="error" class="alert alert-danger py-2">{{ error }}</div>

                <form @submit.prevent="handleSubmit">
                  <div class="mb-3">
                    <label class="form-label">E-mail</label>
                    <div class="input-group bg-light-subtle rounded-3 mb-3">
                      <span class="input-group-text text-muted border-light">
                        <i class="ri-user-2-line"></i>
                      </span>
                      <input v-model="email" type="email" class="form-control form-control-lg border-light bg-light-subtle" placeholder="Digite seu e-mail" required>
                    </div>
                  </div>

                  <div class="mb-4">
                    <label class="form-label">Senha</label>
                    <div class="input-group bg-light-subtle rounded-3 mb-3">
                      <span class="input-group-text text-muted border-light">
                        <i class="ri-lock-2-line"></i>
                      </span>
                      <input v-model="password" type="password" class="form-control form-control-lg border-light bg-light-subtle" placeholder="Digite sua senha" required>
                    </div>
                  </div>

                  <div class="d-grid">
                    <button class="btn btn-primary waves-effect waves-light" type="submit" :disabled="loading">
                      <span v-if="loading" class="spinner-border spinner-border-sm me-1"></span>
                      {{ loading ? 'Entrando...' : 'Entrar' }}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>

          <div class="mt-4 text-center">
            <p class="text-muted mb-1">Demo: <span class="fw-medium">admin@chatzap.com</span> / <span class="fw-medium">123456</span></p>
            <p class="text-muted mb-0">© 2026 ChatZap</p>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
