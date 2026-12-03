import type { Color, PositionEval } from "../api";

interface EvalBarProps {
  evaluation: PositionEval | null;
  orientation: Color;
  locked?: boolean;
}

export function EvalBar({ evaluation, orientation, locked = false }: EvalBarProps) {
  const whitePct = locked || !evaluation ? 50 : Math.max(3, Math.min(97, evaluation.white_pct));
  const whiteAhead = !locked && evaluation ? evaluation.cp_white >= 0 : true;
  const label = locked
    ? "—"
    : evaluation
      ? evaluation.eval_text.replace(/^\+/, "")
      : "0.0";

  // Top fill represents whichever side is at the top of the board
  const topIsBlack = orientation === "white";
  const topPct = topIsBlack ? 100 - whitePct : whitePct;
  const bottomPct = 100 - topPct;

  const whiteBg = "#e8e8e6";
  const blackBg = "#2b2b2b";

  return (
    <div
      className="win-sunken relative w-[26px] shrink-0 overflow-hidden select-none flex flex-col"
      style={{ height: "var(--board-size)" }}
      title={
        locked
          ? "Advantage bar is disabled during live rated games (available in Practice mode or after the game)"
          : evaluation
            ? `Stockfish eval (White): ${evaluation.eval_text}`
            : "Advantage bar"
      }
    >
      {/* Top half */}
      <div
        className="w-full transition-[height] duration-300 ease-out"
        style={{
          height: `${topPct}%`,
          backgroundColor: topIsBlack ? blackBg : whiteBg,
        }}
      />
      {/* Bottom half */}
      <div
        className="w-full transition-[height] duration-300 ease-out"
        style={{
          height: `${bottomPct}%`,
          backgroundColor: topIsBlack ? whiteBg : blackBg,
        }}
      />

      {/* Midline tick at 50% */}
      <div
        className="absolute left-0 right-0 h-[1px] bg-[#808080]/70 pointer-events-none"
        style={{ top: "50%" }}
      />

      {/* Score label at the winning side's edge */}
      {!locked && (
        <span
          className="absolute left-0 right-0 text-center font-mono text-[9px] font-bold leading-none pointer-events-none px-0.5"
          style={{
            ...(whiteAhead === !topIsBlack ? { top: "4px" } : { bottom: "4px" }),
            color: whiteAhead ? "#111111" : "#f0f0f0",
          }}
        >
          {label}
        </span>
      )}
    </div>
  );
}
