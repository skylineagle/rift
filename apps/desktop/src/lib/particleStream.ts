import { trafficMotionPreference } from "@/lib/particlePacing";
import {
  createSpawnClock,
  isFlowing,
  levelOf,
  particlesPerSecond,
  randomBetween,
  readFlowPalette,
  type FlowPalette,
} from "@/lib/particlePacing";
import { bridgeStore, selectBridge } from "@/stores/bridgeStore";
import { themeStore } from "@/stores/themeStore";

type Direction = "AB" | "BA";

type Particle = {
  direction: Direction;
  startedAt: number;
  duration: number;
  lane: number;
  amplitude: number;
  waves: number;
  phase: number;
  radius: number;
};

const MAX_PARTICLES = 140;
const FULL_CIRCLE = Math.PI * 2;
const SMOOTHING = 0.08;
const SETTLED_DELTA = 1;
const LANE_TOP = 0.2;
const LANE_BOTTOM = 0.8;

export const attachParticleStream = (
  canvas: HTMLCanvasElement,
  profileName: string,
) => {
  const context = canvas.getContext("2d");
  if (!context) return () => undefined;
  const motion = trafficMotionPreference();

  let width = 0;
  let height = 0;
  let palette: FlowPalette | null = null;
  let frameHandle = 0;
  let particles: Particle[] = [];
  const clocks = { AB: createSpawnClock(), BA: createSpawnClock() };
  const view = { running: false, targetAb: 0, targetBa: 0, ab: 0, ba: 0 };

  const resize = () => {
    const { clientWidth, clientHeight } = canvas;
    if (!clientWidth || !clientHeight) return;
    const ratio = devicePixelRatio || 1;
    width = clientWidth;
    height = clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    kick();
  };

  const drawDot = (x: number, y: number, radius: number, color: string, alpha: number) => {
    context.save();
    context.globalAlpha = alpha;
    context.fillStyle = color;
    context.beginPath();
    context.arc(x, y, radius, 0, FULL_CIRCLE);
    context.fill();
    context.restore();
  };

  const bore = () => ({ start: height * 0.45, end: width - height * 0.45 });

  const drawReduced = (colors: FlowPalette) => {
    const { start, end } = bore();
    const lanes: [number, string, number][] = [
      [0.32, colors.ab, levelOf(view.ab)],
      [0.68, colors.ba, levelOf(view.ba)],
    ];
    lanes.forEach(([lane, color, level]) => {
      if (!level) return;
      const count = Math.round(4 + level * 18);
      for (let index = 0; index < count; index += 1) {
        const x = start + ((end - start) * (index + 0.5)) / count;
        drawDot(x, height * lane, 1.5, color, 0.35 + 0.5 * level);
      }
    });
  };

  const drawParticle = (particle: Particle, colors: FlowPalette, now: number) => {
    const { start, end } = bore();
    const progress = Math.min(1, (now - particle.startedAt) / particle.duration);
    const forward = particle.direction === "AB";
    const x = forward ? start + (end - start) * progress : end - (end - start) * progress;
    const wave = Math.sin(progress * particle.waves * FULL_CIRCLE + particle.phase);
    const y = height * (LANE_TOP + (LANE_BOTTOM - LANE_TOP) * particle.lane) + wave * height * particle.amplitude;
    const fade = Math.min(1, progress / 0.12) * Math.min(1, (1 - progress) / 0.12);
    const level = levelOf(forward ? view.ab : view.ba);
    drawDot(x, y, particle.radius, forward ? colors.ab : colors.ba, fade * (0.6 + 0.4 * level));
  };

  const spawnDue = (now: number) => {
    (["AB", "BA"] as const).forEach((direction) => {
      const rate = direction === "AB" ? view.ab : view.ba;
      const due = clocks[direction](now, particlesPerSecond(rate));
      for (let count = 0; count < due && particles.length < MAX_PARTICLES; count += 1) {
        particles.push({
          direction,
          startedAt: now,
          duration: randomBetween(1500, 2600),
          lane: Math.random(),
          amplitude: randomBetween(0.05, 0.16),
          waves: randomBetween(0.8, 2.2),
          phase: randomBetween(0, FULL_CIRCLE),
          radius: randomBetween(1.2, 2.2),
        });
      }
    });
  };

  const frame = (now: number) => {
    frameHandle = 0;
    if (!width) return;
    view.ab += (view.targetAb - view.ab) * (motion.matches ? 1 : SMOOTHING);
    view.ba += (view.targetBa - view.ba) * (motion.matches ? 1 : SMOOTHING);
    context.clearRect(0, 0, width, height);
    const colors = (palette ??= readFlowPalette());
    if (view.running && motion.matches) {
      particles = [];
      drawReduced(colors);
      return;
    }
    if (view.running) spawnDue(now);
    particles.forEach((particle) => drawParticle(particle, colors, now));
    particles = particles.filter((particle) => now - particle.startedAt < particle.duration);
    const settling =
      Math.abs(view.ab - view.targetAb) > SETTLED_DELTA || Math.abs(view.ba - view.targetBa) > SETTLED_DELTA;
    const flowing = view.running && (isFlowing(view.ab) || isFlowing(view.ba));
    if (!document.hidden && (particles.length || settling || flowing)) {
      kick();
    }
  };

  function kick() {
    if (!frameHandle) frameHandle = requestAnimationFrame(frame);
  }

  const syncBridge = () => {
    const bridge = selectBridge(bridgeStore.getState(), profileName);
    view.running = bridge.running;
    view.targetAb = bridge.rates.ab;
    view.targetBa = bridge.rates.ba;
    if (!bridge.running) particles = [];
    kick();
  };

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  const stopBridge = bridgeStore.subscribe(syncBridge);
  const stopTheme = themeStore.subscribe(() => {
    palette = null;
    kick();
  });
  document.addEventListener("visibilitychange", resize);
  motion.addEventListener("change", kick);
  syncBridge();

  return () => {
    cancelAnimationFrame(frameHandle);
    observer.disconnect();
    stopBridge();
    stopTheme();
    document.removeEventListener("visibilitychange", resize);
    motion.removeEventListener("change", kick);
  };
};
