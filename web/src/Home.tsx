import { useState } from "react";
import type { ColorChoice, GameState, PlayerProfile, SavedGameSummary } from "./api";
import { Button } from "./components/Button";
import { Checkbox, Select, TextInput } from "./components/Field";
import { Window } from "./components/Window";
import {
  DEFAULT_GAME_CONFIG,
  TIME_PRESETS,
  describeConfig,
  formatTimeControl,
  type GameConfig,
} from "./settings";

const ELO_OPTIONS = [
  600, 800, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900, 2000,
  2200, 2400, 2600,
];

interface HomeProps {
  profile: PlayerProfile | null;
  activeGame: GameState | null;
  savedGames: SavedGameSummary[];
  config: GameConfig;
  lastPlayed: GameConfig | null;
  soundEnabled: boolean;
  busy: boolean;
  error: string;
  onChangeConfig: (next: GameConfig) => void;
  onChangeSound: (enabled: boolean) => void;
  onStartGame: (cfg: GameConfig) => void;
  onResumeActive: () => void;
  onOpenGame: (gameId: string, openReview?: boolean) => void;
  onOpenGamesTab: () => void;
  onSaveElo: (rating: number) => Promise<void>;
}

export function Home({
  profile,
  activeGame,
  savedGames,
  config,
  lastPlayed,
  soundEnabled,
  busy,
  error,
  onChangeConfig,
  onChangeSound,
  onStartGame,
  onResumeActive,
  onOpenGame,
  onOpenGamesTab,
  onSaveElo,
}: HomeProps) {
  const [editingElo, setEditingElo] = useState(false);
  const [eloDraft, setEloDraft] = useState(String(profile?.rating ?? 1200));
  const [customMins, setCustomMins] = useState(
    config.timeControlSeconds > 0 ? String(Math.round(config.timeControlSeconds / 60)) : "10"
  );
  const [customInc, setCustomInc] = useState(String(config.incrementSeconds));

  const nextOpponentElo = profile?.next_opponent_elo ?? 1225;
  const effectiveOppElo = config.autoElo ? nextOpponentElo : config.targetElo;

  const isPresetSelected = (seconds: number, inc: number) =>
    config.timeControlSeconds === seconds && config.incrementSeconds === inc;

  const applyCustomClock = (minsRaw: string, incRaw: string) => {
    setCustomMins(minsRaw);
    setCustomInc(incRaw);
    const m = Math.max(0, Math.min(180, Number(minsRaw) || 0));
    const inc = Math.max(0, Math.min(180, Math.round(Number(incRaw) || 0)));
    onChangeConfig({
      ...config,
      timeControlSeconds: Math.round(m * 60),
      incrementSeconds: inc,
    });
  };

  return (
    <div className="w-full max-w-[1340px] mx-auto flex flex-col gap-3">
      {/* One-line technical orientation for first-time users */}
      <div className="text-[12px] text-[var(--page-muted)] flex flex-wrap items-center justify-between gap-2 px-0.5">
        <span>
          Play sighted or blindfold against{" "}
          <strong className="text-[var(--page-fg)]">Maia-3</strong> (human-like engine,
          always +{profile?.elo_bump ?? 25} Elo above you), then drill your mistakes with{" "}
          <strong className="text-[var(--page-fg)]">Stockfish</strong>.
        </span>
        {profile && (
          <span className="font-mono">
            Elo <strong className="text-[var(--page-fg)]">{profile.rating}</strong> · Peak{" "}
            {profile.peak_rating} · {profile.wins}W-{profile.losses}L
            {profile.draws > 0 ? `-${profile.draws}D` : ""}
          </span>
        )}
      </div>

      {/* Resume banner if an active game is currently in progress */}
      {activeGame && !activeGame.is_over && (
        <div className="win-raised px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <span>
            <strong>Game in progress:</strong> {activeGame.player_color} vs Maia-3 (
            {activeGame.target_elo}) · Move {activeGame.fullmove_number} ·{" "}
            {formatTimeControl(
              activeGame.time_control_seconds,
              activeGame.increment_seconds
            )}
            {activeGame.rated ? " · Rated" : " · Practice"}
          </span>
          <Button onClick={onResumeActive} variant="primary" size="md">
            Resume Active Game
          </Button>
        </div>
      )}

      {/* Quick Start: one-click Default + Last Played */}
      <Window title="quick start — play in one click">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <div className="win-group p-2.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-bold text-[13px]">Default New Game</div>
              <div className="text-[11px] win-muted mt-0.5">
                {describeConfig(DEFAULT_GAME_CONFIG, nextOpponentElo)}
              </div>
            </div>
            <Button
              onClick={() => onStartGame(DEFAULT_GAME_CONFIG)}
              disabled={busy}
              variant="primary"
              size="lg"
              className="shrink-0"
            >
              Play Default
            </Button>
          </div>

          <div className="win-group p-2.5 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="font-bold text-[13px]">Last Played Settings</div>
              <div className="text-[11px] win-muted mt-0.5">
                {lastPlayed
                  ? describeConfig(lastPlayed, nextOpponentElo)
                  : "Start any game below and your settings will be saved here"}
              </div>
            </div>
            <Button
              onClick={() => lastPlayed && onStartGame(lastPlayed)}
              disabled={busy || !lastPlayed}
              variant={lastPlayed ? "primary" : "default"}
              size="lg"
              className="shrink-0"
            >
              Play Last
            </Button>
          </div>
        </div>
      </Window>

      {/* Main two-column custom lobby */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-stretch">
        {/* Left: Time Control Presets + Custom */}
        <Window
          title="1. choose time control"
          right={formatTimeControl(config.timeControlSeconds, config.incrementSeconds)}
          className="flex flex-col"
          bodyClassName="flex-1 flex flex-col justify-between gap-2.5"
        >
          <div className="grid grid-cols-3 gap-2">
            {TIME_PRESETS.map((preset) => {
              const selected = isPresetSelected(preset.seconds, preset.increment);
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    onChangeConfig({
                      ...config,
                      timeControlSeconds: preset.seconds,
                      incrementSeconds: preset.increment,
                    });
                    if (preset.seconds > 0) {
                      setCustomMins(String(preset.seconds / 60));
                      setCustomInc(String(preset.increment));
                    }
                  }}
                  className={`win-btn min-h-[50px] py-2 px-2 text-center flex flex-col items-center justify-center ${
                    selected ? "win-btn-active font-bold" : ""
                  }`}
                >
                  <span className="font-mono text-[14px] leading-tight">
                    {preset.label}
                  </span>
                  <span
                    className={`text-[10px] mt-0.5 ${
                      selected ? "text-[#d0d8ff]" : "win-muted"
                    }`}
                  >
                    {preset.category}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Custom minutes + increment */}
          <div className="win-group p-2.5 flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <span className="font-bold">Custom clock:</span>
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-1.5">
                <span>Minutes</span>
                <TextInput
                  type="number"
                  min="0"
                  max="180"
                  step="1"
                  value={customMins}
                  onChange={(e) => applyCustomClock(e.target.value, customInc)}
                  className="w-16 font-mono"
                />
              </label>
              <label className="inline-flex items-center gap-1.5">
                <span>+ Inc (sec)</span>
                <TextInput
                  type="number"
                  min="0"
                  max="180"
                  step="1"
                  value={customInc}
                  onChange={(e) => applyCustomClock(customMins, e.target.value)}
                  className="w-16 font-mono"
                />
              </label>
            </div>
          </div>
        </Window>

        {/* Right: Game Setup Options (aligned two-column rows) */}
        <Window
          title="2. configure game"
          right={`vs maia3 (${effectiveOppElo})`}
          className="flex flex-col"
          bodyClassName="flex-1 flex flex-col justify-between gap-2.5 text-[12px]"
        >
          <div className="win-group p-2.5 flex flex-col gap-2.5">
            {/* Play as color */}
            <div className="grid grid-cols-[110px_1fr] items-center gap-2">
              <span className="font-bold">Play As</span>
              <div className="grid grid-cols-3 gap-1.5">
                {(["white", "random", "black"] as ColorChoice[]).map((c) => (
                  <Button
                    key={c}
                    size="sm"
                    variant={config.playerColor === c ? "active" : "default"}
                    onClick={() => onChangeConfig({ ...config, playerColor: c })}
                  >
                    {c[0].toUpperCase() + c.slice(1)}
                  </Button>
                ))}
              </div>
            </div>

            {/* Board vision */}
            <div className="grid grid-cols-[110px_1fr] items-center gap-2">
              <span className="font-bold">Board Vision</span>
              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  size="sm"
                  variant={!config.sighted ? "active" : "default"}
                  onClick={() => onChangeConfig({ ...config, sighted: false })}
                >
                  Blindfold (hidden)
                </Button>
                <Button
                  size="sm"
                  variant={config.sighted ? "active" : "default"}
                  onClick={() => onChangeConfig({ ...config, sighted: true })}
                >
                  Board Visible
                </Button>
              </div>
            </div>

            {/* Opponent strength */}
            <div className="grid grid-cols-[110px_1fr] items-center gap-2">
              <span className="font-bold">Opponent Elo</span>
              <div className="flex flex-wrap items-center gap-2">
                <Checkbox
                  label={`Auto +${profile?.elo_bump ?? 25} (vs ${nextOpponentElo})`}
                  checked={config.autoElo}
                  onChange={(e) =>
                    onChangeConfig({ ...config, autoElo: e.target.checked })
                  }
                />
                {!config.autoElo && (
                  <Select
                    value={config.targetElo}
                    onChange={(e) =>
                      onChangeConfig({
                        ...config,
                        targetElo: Number(e.target.value),
                      })
                    }
                  >
                    {ELO_OPTIONS.map((elo) => (
                      <option key={elo} value={elo}>
                        vs {elo}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            </div>

            {/* Your Elo calibration */}
            <div className="grid grid-cols-[110px_1fr] items-center gap-2">
              <span className="font-bold">Your Elo</span>
              {editingElo ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const parsed = Math.round(Number(eloDraft));
                    if (Number.isFinite(parsed) && parsed >= 600 && parsed <= 2600) {
                      void onSaveElo(parsed).then(() => setEditingElo(false));
                    }
                  }}
                  className="inline-flex items-center gap-1.5"
                >
                  <TextInput
                    type="number"
                    min="600"
                    max="2600"
                    value={eloDraft}
                    onChange={(e) => setEloDraft(e.target.value)}
                    className="w-20 font-mono"
                    autoFocus
                  />
                  <Button type="submit" size="sm" variant="primary">
                    Save
                  </Button>
                  <Button size="sm" onClick={() => setEditingElo(false)}>
                    Cancel
                  </Button>
                </form>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-[13px]">
                    {profile?.rating ?? 1200}
                  </span>
                  <Button
                    size="sm"
                    onClick={() => {
                      setEloDraft(String(profile?.rating ?? 1200));
                      setEditingElo(true);
                    }}
                  >
                    Calibrate
                  </Button>
                </div>
              )}
            </div>

            {/* Bot resignation */}
            <div className="grid grid-cols-[110px_1fr] items-center gap-2">
              <span className="font-bold">Bot Resigns</span>
              <div className="grid grid-cols-4 gap-1.5">
                {[
                  { pct: 0, label: "Never" },
                  { pct: 95, label: "95%" },
                  { pct: 97, label: "97%" },
                  { pct: 99, label: "99%" },
                ].map((opt) => (
                  <Button
                    key={opt.pct}
                    size="sm"
                    variant={config.botResignPct === opt.pct ? "active" : "default"}
                    onClick={() => onChangeConfig({ ...config, botResignPct: opt.pct })}
                    title={
                      opt.pct === 0
                        ? "Maia always plays on"
                        : `Maia resigns when your win chance reaches ${opt.pct}% (95% is roughly a clean piece up; 99% is crushing or forced mate)`
                    }
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
            </div>

            {/* Reply delay & sound */}
            <div className="grid grid-cols-[110px_1fr] items-center gap-2">
              <span className="font-bold">Reply Delay</span>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5">
                  <TextInput
                    type="number"
                    min="0"
                    step="0.1"
                    value={config.replyDelaySec}
                    onChange={(e) =>
                      onChangeConfig({ ...config, replyDelaySec: e.target.value })
                    }
                    className="w-16 font-mono"
                  />
                  <span className="win-muted">sec</span>
                </label>
                <Checkbox
                  label="Sound effects"
                  checked={soundEnabled}
                  onChange={(e) => onChangeSound(e.target.checked)}
                />
              </div>
            </div>
          </div>

          {error && (
            <div className="text-[#b91c1c] text-[12px]">error: {error}</div>
          )}

          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] win-muted truncate">
              {describeConfig(config, nextOpponentElo)}
            </span>
            <Button
              onClick={() => onStartGame(config)}
              disabled={busy}
              variant="primary"
              size="lg"
              className="shrink-0"
            >
              {busy ? "Starting..." : "Start Custom Game"}
            </Button>
          </div>
        </Window>
      </div>

      {/* Compact Recent Games strip */}
      <Window
        title={`recent games (${savedGames.length})`}
        right={
          <a
            href="#games"
            onClick={(e) => {
              e.preventDefault();
              onOpenGamesTab();
            }}
            className="!text-white"
          >
            all games &amp; PGN import
          </a>
        }
      >
        {savedGames.length === 0 ? (
          <div className="text-[12px] win-muted">
            No saved games yet. Click <strong>Play Default</strong> above or import a PGN/FEN.
          </div>
        ) : (
          <div className="win-sunken-panel p-1.5 text-[12px]">
            <ul className="list-none m-0 p-0 divide-y divide-[var(--page-border)]">
              {savedGames.slice(0, 5).map((g) => (
                <li
                  key={g.id}
                  className="py-1 px-1 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="truncate">
                    <strong>
                      {g.name || `${g.player_color} vs Maia-3 (${g.target_elo})`}
                    </strong>{" "}
                    <span className="text-[var(--page-muted)]">
                      · {formatTimeControl(g.time_control_seconds, g.increment_seconds)} ·{" "}
                      {g.rated ? "rated" : "practice"} · {g.plies} plies ·{" "}
                      {g.is_over ? `${g.result} (${g.termination})` : "in progress"}
                    </span>
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <Button size="sm" onClick={() => onOpenGame(g.id, false)}>
                      {g.is_over ? "Open" : "Resume"}
                    </Button>
                    {(g.is_over || !g.rated) && g.plies > 0 && (
                      <Button size="sm" onClick={() => onOpenGame(g.id, true)}>
                        Review
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Window>
    </div>
  );
}
