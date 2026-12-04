<script setup lang="ts">
import { onMounted, onUnmounted, ref } from "vue";

// Every 20-40 s a small rock drifts across the home page; catching it starts the minigame.
const emit = defineEmits<{ start: [] }>();
const path = ref<Record<string, string> | null>(null);
let timeout: ReturnType<typeof setTimeout>;

function schedule() {
  timeout = setTimeout(() => {
    const leftToRight = Math.random() < 0.5;
    path.value = {
      "--from-x": leftToRight ? "-60px" : "calc(100vw + 60px)",
      "--to-x": leftToRight ? "calc(100vw + 60px)" : "-60px",
      "--from-y": `${15 + Math.random() * 55}vh`,
      "--to-y": `${15 + Math.random() * 55}vh`,
      "--spin": `${(leftToRight ? 1 : -1) * (300 + Math.random() * 400)}deg`,
    };
  }, 20000 + Math.random() * 20000);
}

function gone() {
  path.value = null;
  schedule();
}

onMounted(() => {
  if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) schedule();
});
onUnmounted(() => clearTimeout(timeout));
</script>

<template>
  <button v-if="path" type="button" class="asteroid" :style="path" aria-label="Catch the asteroid: play a minigame" @click="emit('start')" @animationend.self="gone">
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <path d="M9 4.5 19 3l8.5 6 1.5 9.5-5 8.5-10.5 2.5L5 24 3 13.5Z" />
      <circle cx="12" cy="12" r="3" /><circle cx="20.5" cy="19" r="2.2" /><circle cx="11" cy="22" r="1.5" />
    </svg>
  </button>
</template>

<style scoped>
.asteroid {
  position: fixed;
  top: 0;
  left: 0;
  width: 48px;
  height: 48px;
  margin: -24px 0 0 -24px;
  padding: 8px;
  border: 0;
  border-radius: 50%;
  background: radial-gradient(circle, #f0b37a1c, transparent 70%);
  cursor: pointer;
  z-index: 60;
  animation: cross 18s linear forwards;
}

svg { width: 100%; height: 100%; overflow: visible; animation: spin 18s linear forwards; }
path { fill: #6d6a73; stroke: #a39fa8; stroke-width: 1; stroke-linejoin: round; }
circle { fill: #4c4952; }
.asteroid:is(:hover, :focus-visible) path { stroke: #f0b37a; }

@keyframes cross {
  from { transform: translate(var(--from-x), var(--from-y)); }
  to { transform: translate(var(--to-x), var(--to-y)); }
}

@keyframes spin { to { rotate: var(--spin); } }
</style>
