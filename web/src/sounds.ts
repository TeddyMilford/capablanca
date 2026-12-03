// Subtle Web Audio sound cues — zero external audio assets or dependencies.

let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!ctx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    ctx = new AudioCtx();
  }
  if (ctx.state === "suspended") {
    void ctx.resume();
  }
  return ctx;
}

function tone(
  freq: number,
  durationMs: number,
  type: OscillatorType = "triangle",
  gainPeak = 0.08,
  delayMs = 0
): void {
  const c = getCtx();
  if (!c) return;
  const now = c.currentTime + delayMs / 1000;
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationMs / 1000);
  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(now);
  osc.stop(now + durationMs / 1000 + 0.01);
}

export type SoundKind =
  | "move"
  | "capture"
  | "castle"
  | "check"
  | "illegal"
  | "gameOver";

export function playSound(kind: SoundKind, enabled: boolean): void {
  if (!enabled) return;
  switch (kind) {
    case "move":
      tone(220, 45, "triangle", 0.07);
      break;
    case "capture":
      tone(160, 65, "sawtooth", 0.06);
      tone(110, 50, "triangle", 0.06, 15);
      break;
    case "castle":
      tone(220, 40, "triangle", 0.06, 0);
      tone(280, 45, "triangle", 0.06, 65);
      break;
    case "check":
      tone(520, 70, "sine", 0.07, 0);
      tone(660, 90, "sine", 0.06, 55);
      break;
    case "illegal":
      tone(130, 110, "square", 0.04);
      break;
    case "gameOver":
      tone(330, 120, "triangle", 0.06, 0);
      tone(262, 160, "triangle", 0.06, 110);
      break;
  }
}

export function soundForSan(san: string | null | undefined): SoundKind {
  if (!san) return "move";
  if (san.includes("+") || san.includes("#")) return "check";
  if (san.startsWith("O-O")) return "castle";
  if (san.includes("x")) return "capture";
  return "move";
}
