import type { GameReview, GameState, MoveQuality } from "../api";
import { Button } from "./Button";
import { Window } from "./Window";

interface ScorecardModalProps {
  game: GameState;
  review: GameReview;
  playerRating: number;
  onStartQuiz: () => void;
  onStartWalkthrough: () => void;
  onClose: () => void;
}

const ROWS: {
  key: MoveQuality;
  label: string;
  symbol: string;
  colorClass: string;
}[] = [
  { key: "best", label: "Best", symbol: "★", colorClass: "text-[#0b6623]" },
  { key: "excellent", label: "Excellent", symbol: "!", colorClass: "text-[#1e6f5c]" },
  { key: "good", label: "Good", symbol: "✓", colorClass: "text-[#3a3a3a]" },
  { key: "inaccuracy", label: "Inaccuracy", symbol: "?!", colorClass: "text-[#9a6700]" },
  { key: "mistake", label: "Mistake", symbol: "?", colorClass: "text-[#c25e00]" },
  { key: "blunder", label: "Blunder", symbol: "??", colorClass: "text-[#b91c1c]" },
];

export function ScorecardModal({
  game,
  review,
  playerRating,
  onStartQuiz,
  onStartWalkthrough,
  onClose,
}: ScorecardModalProps) {
  const scorecard = review.scorecard;
  if (!scorecard) return null;

  const whiteName = game.player_color === "white" ? `You (${playerRating})` : `Maia-3 (${game.target_elo})`;
  const blackName = game.player_color === "black" ? `You (${playerRating})` : `Maia-3 (${game.target_elo})`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[460px]"
        onClick={(e) => e.stopPropagation()}
      >
        <Window
          title="stockfish game review scorecard"
          right={`${review.plies_analyzed} plies`}
        >
          <div className="flex flex-col gap-2.5 text-[12px]">
            {/* Result headline */}
            <div className="win-group px-2.5 py-1.5 flex items-center justify-between gap-2">
              <strong className="text-[13px]">
                Result: {game.result} ({game.termination})
              </strong>
              {game.rating_after !== null && game.rating_before !== null && (
                <span className="font-mono text-[11px]">
                  Elo {game.rating_before}→{game.rating_after} (
                  {(game.rating_delta ?? 0) >= 0 ? "+" : ""}
                  {game.rating_delta})
                </span>
              )}
            </div>

            {/* Side-by-side accuracy boxes */}
            <div className="grid grid-cols-2 gap-2">
              <div className="win-group p-2.5 text-center">
                <div className="flex items-center justify-center gap-1.5 text-[12px] font-bold">
                  <span
                    className="w-3 h-3 border border-black inline-block shrink-0"
                    style={{ backgroundColor: "#f4f4f2" }}
                  />
                  <span className="truncate">{whiteName}</span>
                </div>
                <div className="font-mono font-bold text-[24px] leading-tight mt-1 text-[#000080]">
                  {scorecard.white.accuracy.toFixed(1)}%
                </div>
                <div className="text-[10px] win-muted">ACCURACY</div>
              </div>

              <div className="win-group p-2.5 text-center">
                <div className="flex items-center justify-center gap-1.5 text-[12px] font-bold">
                  <span
                    className="w-3 h-3 border border-black inline-block shrink-0"
                    style={{ backgroundColor: "#1f1f1f" }}
                  />
                  <span className="truncate">{blackName}</span>
                </div>
                <div className="font-mono font-bold text-[24px] leading-tight mt-1 text-[#000080]">
                  {scorecard.black.accuracy.toFixed(1)}%
                </div>
                <div className="text-[10px] win-muted">ACCURACY</div>
              </div>
            </div>

            {/* Move-quality breakdown table */}
            <div className="win-group p-2">
              <table className="w-full border-collapse font-mono text-[12px]">
                <thead>
                  <tr className="border-b border-[var(--color-win-shadow)] text-[11px] win-muted">
                    <th className="py-1 text-left font-normal">White</th>
                    <th className="py-1 text-center font-normal">Move Quality</th>
                    <th className="py-1 text-right font-normal">Black</th>
                  </tr>
                </thead>
                <tbody>
                  {ROWS.map((row) => (
                    <tr
                      key={row.key}
                      className="border-b border-[var(--color-win-shadow)]/40 last:border-b-0"
                    >
                      <td className="py-1 text-left font-bold text-[13px] w-16">
                        {scorecard.white.counts[row.key]}
                      </td>
                      <td className={`py-1 text-center font-bold ${row.colorClass}`}>
                        <span className="inline-block w-5">{row.symbol}</span>{" "}
                        {row.label}
                      </td>
                      <td className="py-1 text-right font-bold text-[13px] w-16">
                        {scorecard.black.counts[row.key]}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Action buttons */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-1.5">
                {review.total > 0 && (
                  <Button variant="primary" size="md" onClick={onStartQuiz}>
                    Start Mistake Quiz ({review.total})
                  </Button>
                )}
                <Button
                  variant={review.total === 0 ? "primary" : "default"}
                  size="md"
                  onClick={onStartWalkthrough}
                >
                  Walkthrough Game
                </Button>
              </div>
              <Button size="md" onClick={onClose}>
                Close
              </Button>
            </div>
          </div>
        </Window>
      </div>
    </div>
  );
}
