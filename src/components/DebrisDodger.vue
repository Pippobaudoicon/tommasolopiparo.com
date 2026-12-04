<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { skills } from "./SkillsTicker.vue";

// Zero-G debris dodger: the skill words and some rocks float through the home system,
// the portrait (the sun) bends their paths, and the rocket has to dodge them.
export type Phase = "intro" | "play" | "dying" | "over";
const emit = defineEmits<{ phase: [phase: Phase]; close: [] }>();

// Tuning knobs, all in px and seconds.
const INTRO = 1.5;
const SHIP_RADIUS = 10;
const KEY_THRUST = 910;
const POINTER_PULL = 7; // acceleration per px of distance to the pointer…
const POINTER_MAX = 1260; // …up to this
const DAMPING_KEYS = 0.35; // per second: barely any, it's space
const DAMPING_POINTER = 1.7; // a bit more, so the ship settles near the pointer after a small overshoot
const MAX_SPEED = 840;
const EXHAUST_RATE = 90; // flame particles per second at full thrust
const EXHAUST_LIFE = 0.9; // seconds, at most
const SUN_PULL = 2e6; // debris acceleration = SUN_PULL / distance²
const STAR_BONUS = 10;
// Points come from moving: POINTS_PER_SECOND at cruising speed or faster, down to
// STILL_FACTOR of that when (nearly) still, smooth in between. Speeds shrink on small screens.
const POINTS_PER_SECOND = 1;
const STILL_FACTOR = 0.2;
const STILL_SPEED = 30;
const CRUISE_SPEED = 320;
const BEST_KEY = "debris-dodger-best";

const phase = ref<Phase>("intro");
const seconds = ref(0);
const score = ref(0);
const best = ref(readBest());
const touch = window.matchMedia("(pointer: coarse)").matches;
const canvasRef = ref<HTMLCanvasElement | null>(null);
const againRef = ref<HTMLButtonElement | null>(null);
watch(phase, value => emit("phase", value), { immediate: true });

function readBest() {
  try { return Number(localStorage.getItem(BEST_KEY)) || 0; } catch { return 0; }
}

function saveBest(value: number) {
  try { localStorage.setItem(BEST_KEY, String(value)); } catch { /* private mode: best lasts this visit */ }
}

type Debris = {
  x: number; y: number; vx: number; vy: number; angle: number; spin: number; entered: boolean;
  // A word is a box (half width/height), a rock a circle with a jagged outline.
  word?: { name: string; logo: HTMLImageElement; halfWidth: number; halfHeight: number };
  rock?: { radius: number; outline: Path2D };
};
type Particle = { x: number; y: number; vx: number; vy: number; life: number; max: number; color: string; size: number; glow?: boolean };

const logos = new Map(skills.map(skill => {
  const image = new Image();
  image.src = skill.logo;
  return [skill.name, image];
}));

// Same drawing as Rocket.vue, viewBox 24 × 32.
const shipPaths = {
  flame: new Path2D("M9.6 23.5 12 31l2.4-7.5Z"),
  fin: new Path2D("M7.6 15.5 3.5 20.5v4l4.1-3M16.4 15.5l4.1 5v4l-4.1-3"),
  body: new Path2D("M12 1c3.7 2.7 5 6.9 5 11.4V23.5H7V12.4C7 7.9 8.3 3.7 12 1Z"),
};
// A soft flame-coloured dot, drawn once and stamped for every exhaust particle.
const glowSprite = document.createElement("canvas");
glowSprite.width = glowSprite.height = 32;
{
  const sprite = glowSprite.getContext("2d")!;
  const gradient = sprite.createRadialGradient(16, 16, 0, 16, 16, 16);
  gradient.addColorStop(0, "rgba(255, 236, 214, 1)");
  gradient.addColorStop(0.25, "rgba(240, 179, 122, 0.9)");
  gradient.addColorStop(1, "rgba(240, 179, 122, 0)");
  sprite.fillStyle = gradient;
  sprite.fillRect(0, 0, 32, 32);
}

const FONT = '500 13px "Avenir Next", Avenir, "Segoe UI", sans-serif';

let ctx: CanvasRenderingContext2D | null = null;
let width = window.innerWidth;
let height = window.innerHeight;
let frame = 0;
let previousTime = 0;

const ship = { x: 0, y: 0, vx: 0, vy: 0, angle: 0, thrusting: false, thrust: 0 }; // thrust: 0-1
let exhaustDue = 0;
const launch = { x: 0, y: 0, angle: Math.PI / 4 };
const sun = { x: 0, y: 0 };
let debris: Debris[] = [];
let particles: Particle[] = [];
let star: { x: number; y: number; life: number } | null = null;
let clock = 0; // seconds in the current phase
let survived = 0;
let points = 0; // from moving; stars add to bonus
let bonus = 0;
let spawnIn = 0;
let starIn = 0;
let flash = 0;

let mode: "pointer" | "keys" = "pointer";
let target: { x: number; y: number } | null = null;
let touchOffset = { x: 0, y: 0 };
const keys = new Set<string>();

const center = (element: Element | null) => {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
};

// On small screens everything moves a little slower.
const speedScale = () => Math.min(1, Math.max(0.6, Math.min(width, height) / 800));

function start() {
  const rocket = center(document.querySelector(".rocket"));
  Object.assign(launch, rocket ?? { x: width / 2, y: height + 40 }, { angle: Math.PI / 4 });
  Object.assign(ship, { x: launch.x, y: launch.y, vx: 0, vy: 0, angle: launch.angle, thrusting: false, thrust: 0 });
  Object.assign(sun, center(document.querySelector(".core")) ?? { x: width / 2, y: height / 2 });
  debris = [];
  particles = [];
  star = null;
  clock = survived = points = bonus = flash = 0;
  spawnIn = 1;
  starIn = 6 + Math.random() * 4;
  target = null;
  keys.clear();
  seconds.value = score.value = 0;
  phase.value = "intro";

  // The words visible in the ticker come loose and start drifting: they are the first debris.
  ctx!.font = FONT;
  for (const item of document.querySelectorAll(".ticker-item")) {
    const rect = item.getBoundingClientRect();
    if (rect.right < 0 || rect.left > width || debris.length >= 12) continue;
    const name = item.textContent!.trim();
    debris.push({
      x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
      vx: (Math.random() - 0.5) * 50, vy: -25 - Math.random() * 45,
      angle: 0, spin: (Math.random() - 0.5) * 0.8, entered: true,
      word: makeWord(name),
    });
  }
  loop();
}

function makeWord(name: string) {
  return { name, logo: logos.get(name)!, halfWidth: (ctx!.measureText(name).width + 22) / 2, halfHeight: 9 };
}

function makeRock(radius: number) {
  const outline = new Path2D();
  const corners = 7 + Math.floor(Math.random() * 3);
  for (let i = 0; i < corners; i++) {
    const angle = (i / corners) * Math.PI * 2;
    const r = radius * (0.75 + Math.random() * 0.3);
    if (i === 0) outline.moveTo(Math.cos(angle) * r, Math.sin(angle) * r);
    else outline.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
  }
  outline.closePath();
  return { radius, outline };
}

function spawn() {
  // From a random edge, aimed at a random point in the middle of the screen so it always crosses.
  const margin = 60;
  const side = Math.floor(Math.random() * 4);
  const x = side === 0 ? -margin : side === 1 ? width + margin : Math.random() * width;
  const y = side === 2 ? -margin : side === 3 ? height + margin : Math.random() * height;
  const aimX = width * (0.2 + Math.random() * 0.6);
  const aimY = height * (0.2 + Math.random() * 0.6);
  const speed = (80 + Math.min(survived, 90) * 2.2 + Math.random() * 50) * speedScale();
  const distance = Math.hypot(aimX - x, aimY - y);
  const skill = skills[Math.floor(Math.random() * skills.length)];
  debris.push({
    x, y, vx: ((aimX - x) / distance) * speed, vy: ((aimY - y) / distance) * speed,
    angle: Math.random() * Math.PI * 2, spin: (Math.random() - 0.5) * 2.4, entered: false,
    ...(Math.random() < 0.55 ? { word: makeWord(skill.name) } : { rock: makeRock(10 + Math.random() * 16) }),
  });
}

function burst(x: number, y: number, count: number, colors: string[], speed: number) {
  for (let i = 0; i < count; i++) {
    const angle = Math.random() * Math.PI * 2;
    const velocity = speed * (0.3 + Math.random() * 0.7);
    const life = 0.4 + Math.random() * 0.6;
    particles.push({ x, y, vx: Math.cos(angle) * velocity, vy: Math.sin(angle) * velocity, life, max: life, color: colors[i % colors.length], size: 1 + Math.random() * 2 });
  }
}

function hits(item: Debris) {
  const dx = ship.x - item.x;
  const dy = ship.y - item.y;
  if (item.rock) return Math.hypot(dx, dy) < item.rock.radius * 0.85 + SHIP_RADIUS;
  // Into the word's own (rotated) frame, then circle against box.
  const cos = Math.cos(-item.angle);
  const sin = Math.sin(-item.angle);
  const localX = dx * cos - dy * sin;
  const localY = dx * sin + dy * cos;
  const { halfWidth, halfHeight } = item.word!;
  const nearX = Math.max(-halfWidth, Math.min(halfWidth, localX));
  const nearY = Math.max(-halfHeight, Math.min(halfHeight, localY));
  return Math.hypot(localX - nearX, localY - nearY) < SHIP_RADIUS;
}

function update(delta: number) {
  clock += delta;

  if (phase.value === "intro") {
    // The rocket glides from its button to the middle and turns to face up.
    const t = Math.min(1, clock / INTRO);
    const ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    ship.x = launch.x + (width / 2 - launch.x) * ease;
    ship.y = launch.y + (height / 2 - launch.y) * ease;
    ship.angle = launch.angle * (1 - ease);
    ship.thrusting = true;
    ship.thrust = 0.6;
    if (t === 1) { phase.value = "play"; clock = 0; }
  } else if (phase.value === "play") {
    steer(delta);
    survived += delta;
    seconds.value = Math.floor(survived);
    const t = Math.min(1, Math.max(0, (Math.hypot(ship.vx, ship.vy) / speedScale() - STILL_SPEED) / (CRUISE_SPEED - STILL_SPEED)));
    points += POINTS_PER_SECOND * (STILL_FACTOR + (1 - STILL_FACTOR) * t * t * (3 - 2 * t)) * delta;
    score.value = Math.floor(points) + bonus;

    spawnIn -= delta;
    if (spawnIn <= 0 && debris.length < Math.min(36, 10 + survived / 4)) {
      spawn();
      spawnIn = Math.max(0.3, 1.2 - survived * 0.018) * (0.6 + Math.random() * 0.8);
    }

    starIn -= delta;
    if (!star && starIn <= 0) {
      star = { x: width * (0.12 + Math.random() * 0.76), y: height * (0.15 + Math.random() * 0.7), life: 8 };
    }
    if (star) {
      star.life -= delta;
      if (Math.hypot(ship.x - star.x, ship.y - star.y) < SHIP_RADIUS + 16) {
        bonus += STAR_BONUS;
        burst(star.x, star.y, 18, ["#f0d9a0", "#f0b37a"], 160);
        star = null;
        starIn = 8 + Math.random() * 6;
      } else if (star.life <= 0) {
        star = null;
        starIn = 6 + Math.random() * 6;
      }
    }

    if (debris.some(hits)) {
      phase.value = "dying";
      clock = 0;
      flash = 1;
      burst(ship.x, ship.y, 32, ["#d3efe3", "#4f8d7a", "#f0b37a"], 260);
      star = null;
      if (score.value > best.value) { best.value = score.value; saveBest(score.value); }
    }
  } else if (phase.value === "dying" && clock > 1.1) {
    phase.value = "over";
    return;
  }

  for (const item of debris) {
    const dx = sun.x - item.x;
    const dy = sun.y - item.y;
    const pull = SUN_PULL / Math.max(dx * dx + dy * dy, 120 * 120);
    const distance = Math.hypot(dx, dy) || 1;
    item.vx += (dx / distance) * pull * delta;
    item.vy += (dy / distance) * pull * delta;
    item.x += item.vx * delta;
    item.y += item.vy * delta;
    item.angle += item.spin * delta;
    const inside = item.x > 0 && item.x < width && item.y > 0 && item.y < height;
    if (inside) item.entered = true;
  }
  debris = debris.filter(item => !item.entered || (item.x > -150 && item.x < width + 150 && item.y > -150 && item.y < height + 150));

  if (ship.thrusting && phase.value !== "dying") {
    // Glowing flame puffs out of the back of the ship: more, bigger and longer-lived the harder it thrusts.
    exhaustDue += EXHAUST_RATE * ship.thrust * delta;
    const backX = -Math.sin(ship.angle);
    const backY = Math.cos(ship.angle);
    for (; exhaustDue >= 1 && particles.length < 300; exhaustDue--) {
      const speed = 70 + 120 * ship.thrust * Math.random();
      const life = EXHAUST_LIFE * (0.5 + 0.5 * Math.random()) * (0.6 + 0.4 * ship.thrust);
      particles.push({
        x: ship.x + backX * 17 + (Math.random() - 0.5) * 4, y: ship.y + backY * 17 + (Math.random() - 0.5) * 4,
        vx: ship.vx * 0.25 + backX * speed + (Math.random() - 0.5) * 40, vy: ship.vy * 0.25 + backY * speed + (Math.random() - 0.5) * 40,
        life, max: life, color: "#f0b37a", size: 2.5 + 3.5 * ship.thrust * Math.random(), glow: true,
      });
    }
  } else exhaustDue = 0;
  for (const particle of particles) {
    particle.x += particle.vx * delta;
    particle.y += particle.vy * delta;
    particle.life -= delta;
  }
  particles = particles.filter(particle => particle.life > 0);
  flash = Math.max(0, flash - delta * 3);
}

function steer(delta: number) {
  let ax = 0;
  let ay = 0;
  if (mode === "keys") {
    const has = (...names: string[]) => names.some(name => keys.has(name));
    ax = (has("ArrowRight", "d") ? 1 : 0) - (has("ArrowLeft", "a") ? 1 : 0);
    ay = (has("ArrowDown", "s") ? 1 : 0) - (has("ArrowUp", "w") ? 1 : 0);
    const length = Math.hypot(ax, ay);
    if (length) { ax = (ax / length) * KEY_THRUST; ay = (ay / length) * KEY_THRUST; }
  } else if (target) {
    const dx = target.x - ship.x;
    const dy = target.y - ship.y;
    const distance = Math.hypot(dx, dy);
    if (distance > 4) {
      const pull = Math.min(distance * POINTER_PULL, POINTER_MAX);
      ax = (dx / distance) * pull;
      ay = (dy / distance) * pull;
    }
  }

  ship.thrust = Math.min(1, Math.hypot(ax, ay) / Math.max(KEY_THRUST, POINTER_MAX));
  ship.thrusting = Math.hypot(ax, ay) > 120;
  if (ship.thrusting) {
    // Turn the nose towards the thrust, the short way round.
    const wanted = Math.atan2(ax, -ay);
    const turn = Math.atan2(Math.sin(wanted - ship.angle), Math.cos(wanted - ship.angle));
    ship.angle += turn * Math.min(1, delta * 10);
  }

  const damping = Math.exp(-(mode === "keys" ? DAMPING_KEYS : DAMPING_POINTER) * delta);
  ship.vx = (ship.vx + ax * delta) * damping;
  ship.vy = (ship.vy + ay * delta) * damping;
  const speed = Math.hypot(ship.vx, ship.vy);
  if (speed > MAX_SPEED) { ship.vx *= MAX_SPEED / speed; ship.vy *= MAX_SPEED / speed; }
  ship.x += ship.vx * delta;
  ship.y += ship.vy * delta;

  // Soft walls: bump off the screen edges.
  const edge = SHIP_RADIUS + 4;
  if (ship.x < edge || ship.x > width - edge) { ship.x = Math.max(edge, Math.min(width - edge, ship.x)); ship.vx *= -0.4; }
  if (ship.y < edge || ship.y > height - edge) { ship.y = Math.max(edge, Math.min(height - edge, ship.y)); ship.vy *= -0.4; }
}

function draw() {
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  const fade = phase.value === "dying" ? Math.max(0, 1 - Math.max(0, clock - 0.3) / 0.8) : 1;

  // A faint warm halo around the portrait, so the pull has a visible source.
  const halo = ctx.createRadialGradient(sun.x, sun.y, 0, sun.x, sun.y, 180);
  halo.addColorStop(0, "rgba(240, 179, 122, 0.12)");
  halo.addColorStop(1, "rgba(240, 179, 122, 0)");
  ctx.fillStyle = halo;
  ctx.globalAlpha = fade;
  ctx.fillRect(sun.x - 180, sun.y - 180, 360, 360);

  ctx.font = FONT;
  ctx.textBaseline = "middle";
  for (const item of debris) {
    ctx.save();
    ctx.translate(item.x, item.y);
    ctx.rotate(item.angle);
    if (item.word) {
      const { name, logo, halfWidth } = item.word;
      if (logo.complete && logo.naturalWidth) ctx.drawImage(logo, -halfWidth, -8, 16, 16);
      ctx.fillStyle = "#c9d1de";
      ctx.fillText(name, -halfWidth + 22, 1);
    } else if (item.rock) {
      ctx.fillStyle = "#4a4750";
      ctx.strokeStyle = "#8d8994";
      ctx.lineWidth = 1.2;
      ctx.fill(item.rock.outline);
      ctx.stroke(item.rock.outline);
    }
    ctx.restore();
  }

  if (star) {
    const pulse = 1 + Math.sin(clock * 6) * 0.12;
    ctx.save();
    ctx.globalAlpha = Math.min(1, star.life / 2);
    ctx.translate(star.x, star.y);
    ctx.rotate(clock);
    ctx.scale(pulse, pulse);
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, 26);
    glow.addColorStop(0, "rgba(240, 217, 160, 0.45)");
    glow.addColorStop(1, "rgba(240, 217, 160, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(-26, -26, 52, 52);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 4.5 : 11;
      const angle = (i / 10) * Math.PI * 2 - Math.PI / 2;
      ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
    }
    ctx.fillStyle = "#f0d9a0";
    ctx.fill();
    ctx.restore();
  }

  ctx.globalAlpha = 1;
  for (const particle of particles) {
    const left = particle.life / particle.max;
    ctx.globalAlpha = left;
    if (particle.glow) {
      // Additive, so overlapping puffs burn brighter; the glow is four times the core size.
      const radius = particle.size * 2 * (0.5 + 0.5 * left);
      ctx.globalCompositeOperation = "lighter";
      ctx.drawImage(glowSprite, particle.x - radius, particle.y - radius, radius * 2, radius * 2);
      ctx.globalCompositeOperation = "source-over";
    } else {
      ctx.fillStyle = particle.color;
      ctx.fillRect(particle.x - particle.size / 2, particle.y - particle.size / 2, particle.size, particle.size);
    }
  }
  ctx.globalAlpha = 1;

  if (phase.value !== "dying") {
    ctx.save();
    ctx.translate(ship.x, ship.y);
    ctx.rotate(ship.angle);
    ctx.scale(1.1, 1.1);
    ctx.translate(-12, -16);
    if (ship.thrusting) {
      ctx.save();
      ctx.translate(12, 23.5);
      ctx.scale(1, 0.8 + Math.random() * 0.7);
      ctx.translate(-12, -23.5);
      ctx.fillStyle = "#f0b37a";
      ctx.fill(shipPaths.flame);
      ctx.restore();
    }
    ctx.fillStyle = ctx.strokeStyle = "#4f8d7a";
    ctx.lineJoin = "round";
    ctx.fill(shipPaths.fin);
    ctx.stroke(shipPaths.fin);
    ctx.fillStyle = "#d3efe3";
    ctx.fill(shipPaths.body);
    ctx.beginPath();
    ctx.arc(12, 11, 2.3, 0, Math.PI * 2);
    ctx.fillStyle = "#10261f";
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }

  if (flash > 0) {
    ctx.fillStyle = `rgba(240, 179, 122, ${flash * 0.35})`;
    ctx.fillRect(0, 0, width, height);
  }
}

function tick(time: number) {
  const delta = previousTime ? Math.min((time - previousTime) / 1000, 0.05) : 0;
  previousTime = time;
  update(delta);
  if (phase.value === "over") {
    ctx?.clearRect(0, 0, width, height);
    frame = 0;
    nextTick(() => againRef.value?.focus());
    return;
  }
  draw();
  frame = requestAnimationFrame(tick);
}

function loop() {
  cancelAnimationFrame(frame);
  previousTime = 0;
  frame = document.hidden ? 0 : requestAnimationFrame(tick);
}

function resize() {
  const canvas = canvasRef.value!;
  width = window.innerWidth;
  height = window.innerHeight;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx!.setTransform(ratio, 0, 0, ratio, 0, 0);
  Object.assign(sun, center(document.querySelector(".core")) ?? { x: width / 2, y: height / 2 });
}

function onVisibility() {
  if (document.hidden) { cancelAnimationFrame(frame); frame = 0; }
  else if (phase.value !== "over") loop();
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape") { emit("close"); return; }
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (!["w", "a", "s", "d", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key) || phase.value === "over") return;
  event.preventDefault();
  keys.add(key);
  mode = "keys";
}

function onKeyUp(event: KeyboardEvent) {
  keys.delete(event.key.length === 1 ? event.key.toLowerCase() : event.key);
}

const releaseKeys = () => keys.clear();

function onPointerDown(event: PointerEvent) {
  if (event.pointerType === "mouse") return;
  // Drag on touch: the ship keeps its distance from the finger, so the finger never covers it.
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  mode = "pointer";
  touchOffset = { x: ship.x - event.clientX, y: ship.y - event.clientY };
  target = { x: ship.x, y: ship.y };
}

function onPointerMove(event: PointerEvent) {
  if (event.pointerType === "mouse") {
    mode = "pointer";
    target = { x: event.clientX, y: event.clientY };
  } else if (target) {
    target = { x: event.clientX + touchOffset.x, y: event.clientY + touchOffset.y };
  }
}

function onPointerUp(event: PointerEvent) {
  if (event.pointerType !== "mouse") target = null; // let go: the ship drifts
}

onMounted(() => {
  ctx = canvasRef.value!.getContext("2d");
  resize();
  start();
  window.addEventListener("resize", resize);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", releaseKeys);
  document.addEventListener("visibilitychange", onVisibility);
});

onUnmounted(() => {
  cancelAnimationFrame(frame);
  window.removeEventListener("resize", resize);
  window.removeEventListener("keydown", onKeyDown);
  window.removeEventListener("keyup", onKeyUp);
  window.removeEventListener("blur", releaseKeys);
  document.removeEventListener("visibilitychange", onVisibility);
});
</script>

<template>
  <div class="dodger" :class="{ over: phase === 'over' }">
    <canvas
      ref="canvasRef"
      aria-label="Debris dodger: fly the rocket and avoid the floating debris"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    />

    <div v-if="phase === 'play' || phase === 'dying'" class="hud">
      <span><b>{{ seconds }}</b> s</span>
      <span><b>{{ score }}</b> pts</span>
    </div>
    <p v-if="phase === 'intro' || (phase === 'play' && seconds < 3)" class="hint">
      {{ touch ? "Drag anywhere to fly · dodge the debris · grab the stars" : "Mouse or WASD / arrows to fly · dodge the debris · grab the stars · Esc to quit" }}
    </p>
    <button v-if="phase !== 'over'" type="button" class="quit" aria-label="Quit the game" @click="emit('close')">✕</button>

    <div v-else class="panel" role="dialog" aria-label="Game over">
      <p class="eyebrow">Debris dodger</p>
      <p class="result">You survived <b>{{ seconds }} s</b> · <b>{{ score }}</b> points · Best <b>{{ best }}</b></p>
      <div class="actions">
        <button ref="againRef" type="button" @click="start">Play again</button>
        <button type="button" @click="emit('close')">Close</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dodger {
  position: fixed;
  inset: 0;
  z-index: 90;
}

.dodger.over { pointer-events: none; }

canvas {
  width: 100%;
  height: 100%;
  display: block;
  touch-action: none;
  cursor: crosshair;
}

.hud, .hint, .eyebrow {
  font: 11px/1 ui-monospace, "SF Mono", Menlo, monospace;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #6f7c93;
}

/* Live counter, top-left, opposite the quit button. */
.hud {
  position: absolute;
  top: calc(18px + env(safe-area-inset-top, 0px));
  left: calc(18px + env(safe-area-inset-left, 0px));
  height: 34px;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 0 14px;
  border: 1px solid #a9c1e21f;
  border-radius: 999px;
  background: #080b11b0;
  font-size: 12px;
  letter-spacing: 0.06em;
  text-transform: none;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}

.hud b { color: #e9edf4; font-weight: 500; }

.hint {
  position: absolute;
  bottom: calc(28px + env(safe-area-inset-bottom, 0px));
  left: 16px;
  right: 16px;
  margin: 0;
  text-align: center;
  letter-spacing: 0.08em;
  line-height: 1.6;
  pointer-events: none;
}

.quit, .actions button {
  border: 1px solid #a9c1e21f;
  border-radius: 999px;
  background: #080b11b0;
  color: #a1aabd;
  cursor: pointer;
  transition: color 200ms, border-color 200ms;
}

.quit:hover, .actions button:hover { color: #e9edf4; border-color: #a9c1e244; }

.quit {
  position: absolute;
  top: calc(18px + env(safe-area-inset-top, 0px));
  right: calc(18px + env(safe-area-inset-right, 0px));
  width: 34px;
  height: 34px;
  font-size: 13px;
}

.panel {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: min(380px, calc(100vw - 32px));
  padding: 22px 24px;
  border: 1px solid #a9c1e21f;
  border-radius: 18px;
  background: #080b11e6;
  backdrop-filter: blur(6px);
  text-align: center;
  pointer-events: auto;
  animation: appear 400ms ease-out;
}

.eyebrow { margin: 0 0 12px; font-size: 10px; letter-spacing: 0.18em; }
.result { margin: 0 0 18px; font-size: 14px; color: #a1aabd; }
.result b { color: #e9edf4; font-weight: 500; }
.actions { display: flex; justify-content: center; gap: 10px; }
.actions button { padding: 8px 16px; font-size: 12px; }
.actions button:first-child { color: #bbd8cd; border-color: #4f8d7a88; }

@keyframes appear { from { opacity: 0; transform: translate(-50%, -46%); } }

@media (max-width: 600px) {
  .hud { top: calc(12px + env(safe-area-inset-top, 0px)); left: calc(12px + env(safe-area-inset-left, 0px)); gap: 12px; padding: 0 12px; }
  .quit { top: calc(12px + env(safe-area-inset-top, 0px)); right: calc(12px + env(safe-area-inset-right, 0px)); }
}
</style>
