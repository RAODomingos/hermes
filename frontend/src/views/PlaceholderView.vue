<script setup>
// Conteúdo temporário (aba) de funcionalidades futuras em Recursos.
// Ao implementar o módulo, troque o componente da aba em ResourcesView.vue pela view definitiva.
defineProps({
  title: { type: String, default: 'Funcionalidade' },
  description: { type: String, default: '' },
  icon: { type: String, default: 'ri-lightbulb-line' },
  planned: { type: Array, default: () => [] },
});
</script>

<template>
  <div>
      <div class="text-center py-4 px-2">
        <span class="avatar-title rounded-circle bg-primary-subtle text-primary mx-auto mb-4" style="width:80px;height:80px;display:inline-flex;align-items:center;justify-content:center;">
          <i :class="icon" style="font-size:34px;"></i>
        </span>
        <h5 class="mb-2">{{ title }} <span class="badge bg-warning-subtle text-warning border border-warning-subtle align-middle ms-1">Em breve</span></h5>
        <p class="text-muted mb-0 mx-auto" style="max-width:520px;">{{ description }}</p>

        <div v-if="planned.length" class="text-start mx-auto mt-4" style="max-width:520px;">
          <p class="text-muted small text-uppercase fw-semibold mb-2">Planejado</p>
          <ul class="list-unstyled mb-0">
            <li v-for="(item, i) in planned" :key="i" class="d-flex align-items-start gap-2 mb-2">
              <i class="ri-check-line text-success mt-1"></i>
              <span>{{ item }}</span>
            </li>
          </ul>
        </div>
      </div>
  </div>
</template>
