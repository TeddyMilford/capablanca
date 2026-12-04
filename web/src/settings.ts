import type { ColorChoice } from "./api";

export interface GameConfig {
  timeControlSeconds: number; // 0 = unlimited
  incrementSeconds: number;
  playerColor: ColorChoice;
  autoElo: boolean;
  targetElo: number;
  rated: boolean;
  sighted: boolean;
  replyDelaySec: string;
  botResignPct: number; // 0 = bot never resigns
}

export interface TimePreset {
  label: string;
  category: string;
  seconds: number;
  increment: number;
}

export const TIME_PRESETS: TimePreset[] = [
  { label: "3+0", category: "Blitz", seconds: 180, increment: 0 },
  { label: "3+2", category: "Blitz", seconds: 180, increment: 2 },
  { label: "5+0", category: "Blitz", seconds: 300, increment: 0 },
  { label: "5+3", category: "Blitz", seconds: 300, increment: 3 },
  { label: "10+0", category: "Rapid", seconds: 600, increment: 0 },
  { label: "10+5", category: "Rapid", seconds: 600, increment: 5 },
  { label: "15+10", category: "Rapid", seconds: 900, increment: 10 },
  { label: "30+0", category: "Classical", seconds: 1800, increment: 0 },
  { label: "Unlimited", category: "No clock", seconds: 0, increment: 0 },
];

export const DEFAULT_GAME_CONFIG: GameConfig = {
  timeControlSeconds: 600,
  incrementSeconds: 0,
  playerColor: "random",
  autoElo: true,
  targetElo: 1500,
  rated: true,
  sighted: false,
  replyDelaySec: "0.8",
  botResignPct: 97,
};

const LAST_PLAYED_KEY = "last_played_config_v1";

export function loadLastPlayedConfig(): GameConfig | null {
  try {
    const raw = window.localStorage.getItem(LAST_PLAYED_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GameConfig>;
    return {
      timeControlSeconds:
        typeof parsed.timeControlSeconds === "number" ? parsed.timeControlSeconds : 600,
      incrementSeconds:
        typeof parsed.incrementSeconds === "number" ? parsed.incrementSeconds : 0,
      playerColor:
        parsed.playerColor === "white" ||
        parsed.playerColor === "black" ||
        parsed.playerColor === "random"
          ? parsed.playerColor
          : "random",
      autoElo: typeof parsed.autoElo === "boolean" ? parsed.autoElo : true,
      targetElo: typeof parsed.targetElo === "number" ? parsed.targetElo : 1500,
      rated: true, // every lobby game counts toward Elo
      sighted: typeof parsed.sighted === "boolean" ? parsed.sighted : false,
      replyDelaySec:
        typeof parsed.replyDelaySec === "string" ? parsed.replyDelaySec : "0.8",
      botResignPct: typeof parsed.botResignPct === "number" ? parsed.botResignPct : 97,
    };
  } catch {
    return null;
  }
}

export function saveLastPlayedConfig(config: GameConfig): void {
  window.localStorage.setItem(LAST_PLAYED_KEY, JSON.stringify(config));
}

export function formatTimeControl(seconds: number, increment: number): string {
  if (seconds <= 0) return "Unlimited";
  const mins = seconds % 60 === 0 ? `${seconds / 60}` : `${(seconds / 60).toFixed(1)}`;
  return `${mins}+${increment}`;
}

export function formatClockMs(ms: number | null): string {
  if (ms === null) return "—";
  const clamped = Math.max(0, ms);
  const totalSec = Math.ceil(clamped / 1000);
  if (clamped > 0 && clamped < 20000) {
    const secs = Math.floor(clamped / 1000);
    const tenths = Math.floor((clamped % 1000) / 100);
    return `0:${String(secs).padStart(2, "0")}.${tenths}`;
  }
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function describeConfig(config: GameConfig, nextOpponentElo: number): string {
  const tc = formatTimeControl(config.timeControlSeconds, config.incrementSeconds);
  const mode = config.rated ? "Rated" : "Practice";
  const opp = config.autoElo ? `Auto vs ${nextOpponentElo}` : `vs ${config.targetElo}`;
  const vision = config.sighted ? "Board ON" : "Blindfold";
  const color =
    config.playerColor === "random"
      ? "Random color"
      : config.playerColor === "white"
        ? "White"
        : "Black";
  return `${tc} · ${mode} · ${opp} · ${color} · ${vision}`;
}
