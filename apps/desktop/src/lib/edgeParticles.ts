import { trafficMotionPreference } from "@/lib/particlePacing";
import {
  createSpawnClock,
  isFlowing,
  particlesPerSecond,
  randomBetween,
} from "@/lib/particlePacing";
import { isConnectionActive } from "@/lib/sideStatus";
import type { SideName } from "@/lib/types";
import {
  bridgeStore,
  selectBridge,
  selectConnection,
  selectConnectionRates,
} from "@/stores/bridgeStore";

type Direction = "forward" | "backward";

type EdgeParticle = {
  element: SVGCircleElement;
  direction: Direction;
  startedAt: number;
  duration: number;
};

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const MAX_PARTICLES = 40;
const FADE_FRACTION = 0.15;

const forwardColor = "var(--ab)";
const backwardColor = "var(--ba)";

const createCircle = (direction: Direction) => {
  const circle = document.createElementNS(SVG_NAMESPACE, "circle");
  circle.setAttribute("r", "2.2");
  circle.style.fill = direction === "forward" ? forwardColor : backwardColor;
  return circle;
};

export const attachEdgeParticles = (
  group: SVGGElement,
  profileName: string,
  side: SideName,
  connection: string,
) => {
  const motion = trafficMotionPreference();
  let particles: EdgeParticle[] = [];
  let frameHandle = 0;
  const clocks = { forward: createSpawnClock(), backward: createSpawnClock() };
  const view = { active: false, forward: 0, backward: 0 };

  const syncBridge = () => {
    const bridge = selectBridge(bridgeStore.getState(), profileName);
    const rates = selectConnectionRates(bridge, connection);
    view.active = isConnectionActive(bridge.running, selectConnection(bridge, connection));
    view.forward = side === "A" ? rates.received : rates.sent;
    view.backward = side === "A" ? rates.sent : rates.received;
    if (!view.active || motion.matches) clear();
    kick();
  };

  const clear = () => {
    particles.forEach((particle) => particle.element.remove());
    particles = [];
  };

  const spawnDue = (now: number) => {
    (["forward", "backward"] as const).forEach((direction) => {
      const due = clocks[direction](now, particlesPerSecond(view[direction]));
      for (let count = 0; count < due && particles.length < MAX_PARTICLES; count += 1) {
        const element = createCircle(direction);
        group.appendChild(element);
        particles.push({ element, direction, startedAt: now, duration: randomBetween(1100, 1800) });
      }
    });
  };

  const place = (path: SVGPathElement, particle: EdgeParticle, now: number) => {
    const progress = Math.min(1, (now - particle.startedAt) / particle.duration);
    const along = particle.direction === "forward" ? progress : 1 - progress;
    const point = path.getPointAtLength(along * path.getTotalLength());
    const fade = Math.min(1, progress / FADE_FRACTION) * Math.min(1, (1 - progress) / FADE_FRACTION);
    particle.element.setAttribute("cx", String(point.x));
    particle.element.setAttribute("cy", String(point.y));
    particle.element.style.opacity = String(fade);
  };

  const frame = (now: number) => {
    frameHandle = 0;
    const path = group.querySelector("path");
    if (!path) return;
    if (view.active && !motion.matches) spawnDue(now);
    particles.forEach((particle) => place(path, particle, now));
    particles = particles.filter((particle) => {
      const finished = now - particle.startedAt >= particle.duration;
      if (finished) particle.element.remove();
      return !finished;
    });
    const flowing = view.active && (isFlowing(view.forward) || isFlowing(view.backward));
    if (!document.hidden && !motion.matches && (particles.length || flowing)) {
      frameHandle = requestAnimationFrame(frame);
    }
  };

  function kick() {
    if (!frameHandle) frameHandle = requestAnimationFrame(frame);
  }

  const stopBridge = bridgeStore.subscribe(syncBridge);
  motion.addEventListener("change", syncBridge);
  syncBridge();

  return () => {
    cancelAnimationFrame(frameHandle);
    stopBridge();
    motion.removeEventListener("change", syncBridge);
    clear();
  };
};
