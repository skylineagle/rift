export type FlowPalette = { ab: string; ba: string };

const MAX_FRAME_GAP_MS = 100;
const IDLE_RATE = 0.5;

export const levelOf = (rate: number) =>
  rate <= IDLE_RATE ? 0 : Math.max(0.18, Math.min(1, Math.log10(rate) / 4.7));

export const particlesPerSecond = (rate: number) =>
  rate <= IDLE_RATE ? 0 : 1.5 + levelOf(rate) * 12;

export const isFlowing = (rate: number) => rate > IDLE_RATE;

export const readFlowPalette = (): FlowPalette => {
  const styles = getComputedStyle(document.documentElement);
  return {
    ab: styles.getPropertyValue("--ab").trim(),
    ba: styles.getPropertyValue("--ba").trim(),
  };
};

export const createSpawnClock = () => {
  let lastFrame = 0;
  let carry = 0;
  return (now: number, perSecond: number) => {
    const elapsed = lastFrame ? Math.min(now - lastFrame, MAX_FRAME_GAP_MS) : 0;
    lastFrame = now;
    carry = perSecond > 0 ? carry + (perSecond * elapsed) / 1000 : 0;
    const due = Math.floor(carry);
    carry -= due;
    return due;
  };
};

export const randomBetween = (minimum: number, maximum: number) =>
  minimum + Math.random() * (maximum - minimum);

export const trafficMotionPreference = () =>
  matchMedia(navigator.userAgent.includes("Windows NT") ? "not all" : "(prefers-reduced-motion: reduce)");
