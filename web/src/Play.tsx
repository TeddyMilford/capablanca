import { useCallback, useEffect, useRef, useState } from "react";
import {
  abortGame,
  analysisMove,
  claimDraw,
  createGame,
  deleteGame,
  flagGame,
  getGame,
  getGameEval,
  getGameReview,
  getProfile,
  importPgn,
  listGames,
  peekBoard,
  playMove,
  resignGame,
  revealReviewMove,
  runGameReview,
  saveGame,
  tryReviewMove,
  undoMove,
  updateProfile,
  type AnalysisPosition,
  type Color,
  type GameReview,
  type GameState,
  type PlayerProfile,
  type PositionEval,
  type SavedGameSummary,
} from "./api";
import { Board } from "./components/Board";
import { Button } from "./components/Button";
import { EvalBar } from "./components/EvalBar";
import { Checkbox, TextInput } from "./components/Field";
import { ScorecardModal } from "./components/ScorecardModal";
import { StatusBar } from "./components/StatusBar";
import { Window } from "./components/Window";
import { Home } from "./Home";
import {
  DEFAULT_GAME_CONFIG,
  formatClockMs,
  formatTimeControl,
  loadLastPlayedConfig,
  saveLastPlayedConfig,
  type GameConfig,
} from "./settings";
import { playSound, soundForSan } from "./sounds";

export type AppView = "home" | "play";

const PROMO_OPTIONS: { code: string; label: string }[] = [
  { code: "q", label: "Queen" },
  { code: "r", label: "Rook" },
  { code: "b", label: "Bishop" },
  { code: "n", label: "Knight" },
];

function parseDelayMs(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1000);
}

function loadSoundEnabled(): boolean {
  const saved = window.localStorage.getItem("sound_enabled");
  return saved === null ? true : saved === "true";
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function downloadPgnFile(game: GameState): void {
  const blob = new Blob([game.pgn + "\n"], { type: "application/x-chess-pgn" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const slug = (game.name || `game-${game.id}`)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  a.href = url;
  a.download = `${slug || game.id}.pgn`;
  a.click();
  URL.revokeObjectURL(url);
}

function formatResultHeadline(game: GameState): string {
  if (game.termination === "aborted") return "Game aborted";
  const winner =
    game.result === "1-0"
      ? "White wins"
      : game.result === "0-1"
        ? "Black wins"
        : "Draw";
  const reasonMap: Record<string, string> = {
    checkmate: "by checkmate",
    resign: "by resignation",
    timeout: "on time",
    stalemate: "by stalemate",
    insufficient_material: "by insufficient material",
    fivefold_repetition: "by repetition",
    seventyfive_moves: "by 75-move rule",
    draw_claimed: "by claim",
  };
  const reason = reasonMap[game.termination] || game.termination;
  return `${winner} ${reason} (${game.result})`;
}

interface MoveRow {
  num: number;
  white: { san: string; ply: number };
  black?: { san: string; ply: number };
}

function buildMoveRows(moves: string[]): MoveRow[] {
  const rows: MoveRow[] = [];
  for (let i = 0; i < moves.length; i += 2) {
    rows.push({
      num: Math.floor(i / 2) + 1,
      white: { san: moves[i], ply: i + 1 },
      black: moves[i + 1] ? { san: moves[i + 1], ply: i + 2 } : undefined,
    });
  }
  return rows;
}

function looksLikeFen(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes("\n")) return false;
  const parts = trimmed.split(/\s+/);
  return parts.length >= 4 && parts.length <= 6 && parts[0].split("/").length === 8;
}

interface PlayProps {
  view: AppView;
  onChangeView: (view: AppView) => void;
  openGamesSignal: number;
  onSetNightMode: (enabled: boolean) => void;
}

export function Play({
  view,
  onChangeView,
  openGamesSignal,
  onSetNightMode,
}: PlayProps) {
  const [lastPlayed, setLastPlayed] = useState<GameConfig | null>(loadLastPlayedConfig);
  const [config, setConfig] = useState<GameConfig>(
    () => loadLastPlayedConfig() ?? DEFAULT_GAME_CONFIG
  );
  const [showBoard, setShowBoard] = useState<boolean>(() => config.sighted);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(loadSoundEnabled);

  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [rightTab, setRightTab] = useState<"notation" | "review" | "games" | "import">("notation");
  const [importText, setImportText] = useState<string>("");
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [game, setGame] = useState<GameState | null>(null);
  const [savedGames, setSavedGames] = useState<SavedGameSummary[]>([]);
  const [loadingInitial, setLoadingInitial] = useState<boolean>(true);
  const [moveText, setMoveText] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [waitingReply, setWaitingReply] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const [peeking, setPeeking] = useState<boolean>(false);
  const [flipped, setFlipped] = useState<boolean>(false);
  const [viewPly, setViewPly] = useState<number | null>(null);
  const [pendingPromo, setPendingPromo] = useState<string | null>(null);
  const [boardResetKey, setBoardResetKey] = useState<number>(0);
  const [lastMoveSpoken, setLastMoveSpoken] = useState<string>("");
  const [pgnCopied, setPgnCopied] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [savingOpen, setSavingOpen] = useState<boolean>(false);
  const [saveName, setSaveName] = useState<string>("");
  const [saveNotice, setSaveNotice] = useState<string>("");
  // Free play on a finished game: moves made on top of a game position.
  const [freeLine, setFreeLine] = useState<AnalysisPosition[]>([]);
  // Legal moves for the game position free play starts from.
  const [freeRoot, setFreeRoot] = useState<AnalysisPosition | null>(null);
  const [confirmingResign, setConfirmingResign] = useState<boolean>(false);

  // Live clock display state
  const [whiteClockMs, setWhiteClockMs] = useState<number | null>(null);
  const [blackClockMs, setBlackClockMs] = useState<number | null>(null);
  const turnStartedAtRef = useRef<number>(Date.now());
  const flagSentRef = useRef<boolean>(false);

  // Stockfish review quiz state
  const [review, setReview] = useState<GameReview | null>(null);
  const [reviewLoading, setReviewLoading] = useState<boolean>(false);
  const [reviewError, setReviewError] = useState<string>("");
  const [activeMistakeIdx, setActiveMistakeIdx] = useState<number | null>(null);
  const [hintShown, setHintShown] = useState<boolean>(false);
  const [retryFeedback, setRetryFeedback] = useState<{
    correct: boolean;
    message: string;
  } | null>(null);
  const [reviewMoveText, setReviewMoveText] = useState<string>("");
  const [reviewSubMode, setReviewSubMode] = useState<"quiz" | "walkthrough">("quiz");
  const [reviewPly, setReviewPly] = useState<number | null>(null);
  const [scorecardOpen, setScorecardOpen] = useState<boolean>(false);
  const [positionEval, setPositionEval] = useState<PositionEval | null>(null);

  const peekTimerRef = useRef<number | null>(null);
  const replyTimerRef = useRef<number | null>(null);
  const moveInputRef = useRef<HTMLInputElement | null>(null);
  const moveListRef = useRef<HTMLDivElement | null>(null);

  const replyDelayMs = parseDelayMs(config.replyDelaySec);

  useEffect(() => {
    window.localStorage.setItem("sound_enabled", String(soundEnabled));
  }, [soundEnabled]);

  useEffect(() => {
    if (openGamesSignal > 0) {
      setRightTab("games");
    }
  }, [openGamesSignal]);

  const refreshSavedGames = useCallback(async () => {
    try {
      const items = await listGames();
      setSavedGames(items);
    } catch {
      // Ignore transient refresh errors
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    try {
      const p = await getProfile();
      setProfile(p);
    } catch {
      // Ignore transient refresh errors
    }
  }, []);

  const syncClocksFromGame = useCallback((g: GameState | null) => {
    if (!g || g.time_control_seconds <= 0) {
      setWhiteClockMs(null);
      setBlackClockMs(null);
      return;
    }
    setWhiteClockMs(g.white_time_ms);
    setBlackClockMs(g.black_time_ms);
    turnStartedAtRef.current = Date.now();
    flagSentRef.current = false;
  }, []);

  const setActiveGame = useCallback(
    (next: GameState | null) => {
      setGame(next);
      setViewPly(null);
      setPendingPromo(null);
      setConfirmingResign(false);
      syncClocksFromGame(next);
      if (next) {
        window.localStorage.setItem("active_game_id", next.id);
      } else {
        window.localStorage.removeItem("active_game_id");
      }
    },
    [syncClocksFromGame]
  );

  // Restore active game + saved games list + rating profile on page load / refresh
  useEffect(() => {
    let cancelled = false;
    async function restore() {
      const activeId = window.localStorage.getItem("active_game_id");
      const [gamesList, restoredGame, loadedProfile] = await Promise.all([
        listGames().catch(() => [] as SavedGameSummary[]),
        activeId ? getGame(activeId).catch(() => null) : Promise.resolve(null),
        getProfile().catch(() => null),
      ]);
      if (cancelled) return;
      setSavedGames(gamesList);
      if (loadedProfile) {
        setProfile(loadedProfile);
      }
      if (restoredGame) {
        setGame(restoredGame);
        setShowBoard(restoredGame.sighted);
        syncClocksFromGame(restoredGame);
        setLastMoveSpoken(
          restoredGame.moves[restoredGame.moves.length - 1] || ""
        );
      } else if (activeId) {
        window.localStorage.removeItem("active_game_id");
      }
      setLoadingInitial(false);
    }
    void restore();
    return () => {
      cancelled = true;
    };
  }, [syncClocksFromGame]);

  // Load any cached Stockfish review whenever the active game ID or ply count changes
  useEffect(() => {
    if (!game) {
      setReview(null);
      setActiveMistakeIdx(null);
      setReviewError("");
      setRetryFeedback(null);
      setHintShown(false);
      return;
    }
    let cancelled = false;
    void getGameReview(game.id)
      .then((cached) => {
        if (cancelled) return;
        setReview(cached);
        setReviewPly(null);
        if (cached && cached.mistakes.length > 0) {
          const firstPending = cached.mistakes.findIndex((m) => m.status === "pending");
          setActiveMistakeIdx(firstPending >= 0 ? firstPending : 0);
          setReviewSubMode("quiz");
        } else {
          setActiveMistakeIdx(null);
          if (cached) setReviewSubMode("walkthrough");
        }
      })
      .catch(() => {
        if (!cancelled) setReview(null);
      });
    return () => {
      cancelled = true;
    };
  }, [game?.id, game?.moves.length]);

  const inReviewTab = Boolean(game && rightTab === "review" && review);
  const activeMistake =
    inReviewTab && reviewSubMode === "quiz" && activeMistakeIdx !== null
      ? (review!.mistakes[activeMistakeIdx] ?? null)
      : null;
  // In quiz mode, we're actively quizzing only when the user hasn't stepped away with arrow keys
  const inReviewQuiz = Boolean(activeMistake && reviewPly === null);

  const showEvalBar = inReviewTab;
  const maxPly = game ? game.moves.length : 0;
  const currentReviewPly =
    reviewPly !== null
      ? Math.max(0, Math.min(reviewPly, maxPly))
      : activeMistake
        ? Math.max(0, activeMistake.ply - 1)
        : maxPly;
  const evalTargetPly = inReviewTab
    ? currentReviewPly
    : viewPly === null
      ? maxPly
      : viewPly;

  // Only populate the advantage bar during Stockfish review (never during gameplay)
  useEffect(() => {
    if (view !== "play" || !game || !showEvalBar) {
      setPositionEval(null);
      return;
    }
    const cached = review?.ply_evals?.[evalTargetPly];
    if (cached) {
      setPositionEval(cached);
      return;
    }
    let cancelled = false;
    void getGameEval(game.id, evalTargetPly)
      .then((ev) => {
        if (!cancelled) setPositionEval(ev);
      })
      .catch(() => {
        // Ignore transient eval errors
      });
    return () => {
      cancelled = true;
    };
  }, [evalTargetPly, game?.id, review?.ply_evals, showEvalBar, view]);

  // Live ticking chess clock
  useEffect(() => {
    if (
      view !== "play" ||
      !game ||
      game.is_over ||
      game.time_control_seconds <= 0 ||
      game.moves.length < 1 ||
      inReviewQuiz
    ) {
      return;
    }
    const baseWhite = game.white_time_ms ?? game.time_control_seconds * 1000;
    const baseBlack = game.black_time_ms ?? game.time_control_seconds * 1000;
    turnStartedAtRef.current = Date.now();

    const interval = window.setInterval(() => {
      const elapsed = Date.now() - turnStartedAtRef.current;
      if (game.turn === "white") {
        const rem = Math.max(0, baseWhite - elapsed);
        setWhiteClockMs(rem);
        setBlackClockMs(baseBlack);
        if (rem <= 0 && !flagSentRef.current) {
          flagSentRef.current = true;
          void flagGame(game.id, "white")
            .then((ended) => {
              setActiveGame(ended);
              playSound("gameOver", soundEnabled);
              void refreshSavedGames();
              void refreshProfile();
            })
            .catch(() => {
              flagSentRef.current = false;
            });
        }
      } else {
        const rem = Math.max(0, baseBlack - elapsed);
        setBlackClockMs(rem);
        setWhiteClockMs(baseWhite);
        if (rem <= 0 && !flagSentRef.current) {
          flagSentRef.current = true;
          void flagGame(game.id, "black")
            .then((ended) => {
              setActiveGame(ended);
              playSound("gameOver", soundEnabled);
              void refreshSavedGames();
              void refreshProfile();
            })
            .catch(() => {
              flagSentRef.current = false;
            });
        }
      }
    }, 100);

    return () => window.clearInterval(interval);
  }, [
    game,
    inReviewQuiz,
    refreshProfile,
    refreshSavedGames,
    setActiveGame,
    soundEnabled,
    view,
  ]);

  const clearPeekTimer = useCallback(() => {
    if (peekTimerRef.current !== null) {
      window.clearTimeout(peekTimerRef.current);
      peekTimerRef.current = null;
    }
  }, []);

  const clearReplyTimer = useCallback(() => {
    if (replyTimerRef.current !== null) {
      window.clearTimeout(replyTimerRef.current);
      replyTimerRef.current = null;
    }
    setWaitingReply(false);
  }, []);

  useEffect(() => {
    return () => {
      clearPeekTimer();
      clearReplyTimer();
    };
  }, [clearPeekTimer, clearReplyTimer]);

  const applyWithReplyDelay = useCallback(
    (next: GameState) => {
      clearReplyTimer();
      if (next.before_reply && next.opponent_move_san && replyDelayMs > 0) {
        const intermediate: GameState = {
          ...next,
          fen: next.before_reply.fen,
          turn: next.before_reply.turn,
          fullmove_number: next.before_reply.fullmove_number,
          in_check: next.before_reply.in_check,
          moves: next.before_reply.moves,
          last_move: next.before_reply.last_move,
          is_over: false,
          legal_dests: {},
          promotion_dests: [],
        };
        setActiveGame(intermediate);
        if (next.player_move_san) {
          setLastMoveSpoken(next.player_move_san);
          playSound(soundForSan(next.player_move_san), soundEnabled);
        }
        setWaitingReply(true);
        replyTimerRef.current = window.setTimeout(() => {
          replyTimerRef.current = null;
          setWaitingReply(false);
          setActiveGame(next);
          setLastMoveSpoken(
            next.opponent_move_san ||
              next.player_move_san ||
              next.moves[next.moves.length - 1] ||
              ""
          );
          playSound(
            next.is_over ? "gameOver" : soundForSan(next.opponent_move_san),
            soundEnabled
          );
          window.setTimeout(() => moveInputRef.current?.focus(), 0);
        }, replyDelayMs);
      } else {
        setActiveGame(next);
        const latest =
          next.opponent_move_san ||
          next.player_move_san ||
          next.moves[next.moves.length - 1] ||
          "";
        setLastMoveSpoken(latest);
        if (latest) {
          playSound(
            next.is_over ? "gameOver" : soundForSan(latest),
            soundEnabled
          );
        }
        window.setTimeout(() => moveInputRef.current?.focus(), 0);
      }
    },
    [clearReplyTimer, replyDelayMs, setActiveGame, soundEnabled]
  );

  const startGameWithConfig = useCallback(
    async (cfg: GameConfig, opts?: { skipConfirm?: boolean; startingFen?: string }) => {
      if (!opts?.skipConfirm && game && !game.is_over && game.moves.length > 0) {
        const ok = window.confirm(
          "Start a new game? Your current game is already saved in Saved Games."
        );
        if (!ok) return;
      }
      setBusy(true);
      setError("");
      setReviewError("");
      setPgnCopied(false);
      setSaveNotice("");
      setSavingOpen(false);
      setConfirmingResign(false);
      setFlipped(false);
      clearPeekTimer();
      clearReplyTimer();
      setPeeking(false);
      try {
        const isSpar = Boolean(opts?.startingFen);
        const effectiveSighted = isSpar ? true : cfg.sighted;
        const next = await createGame({
          player_color: cfg.playerColor,
          target_elo: cfg.autoElo ? undefined : cfg.targetElo,
          sighted: effectiveSighted,
          starting_fen: opts?.startingFen ?? "",
          rated: isSpar ? false : cfg.rated,
          time_control_seconds: isSpar ? 0 : cfg.timeControlSeconds,
          increment_seconds: isSpar ? 0 : cfg.incrementSeconds,
        });
        setShowBoard(effectiveSighted);
        if (!isSpar) {
          setConfig(cfg);
          saveLastPlayedConfig(cfg);
          setLastPlayed(cfg);
        }
        setReview(null);
        setActiveMistakeIdx(null);
        setReviewPly(null);
        setRetryFeedback(null);
        setHintShown(false);
        setMoveText("");
        setRightTab("notation");
        onChangeView("play");
        applyWithReplyDelay(next);
        setBoardResetKey((k) => k + 1);
        void refreshSavedGames();
      } catch (err) {
        playSound("illegal", soundEnabled);
        const msg = err instanceof Error ? err.message : "Failed to start game.";
        setError(msg);
        setReviewError(msg);
      } finally {
        setBusy(false);
      }
    },
    [
      applyWithReplyDelay,
      clearPeekTimer,
      clearReplyTimer,
      game,
      onChangeView,
      refreshSavedGames,
      soundEnabled,
    ]
  );

  const handleRematch = useCallback(() => {
    if (!game) return;
    const baseCfg = lastPlayed ?? config;
    const swappedColor =
      baseCfg.playerColor === "random"
        ? "random"
        : game.player_color === "white"
          ? "black"
          : "white";
    void startGameWithConfig(
      {
        ...baseCfg,
        playerColor: swappedColor,
        timeControlSeconds: game.time_control_seconds,
        incrementSeconds: game.increment_seconds,
        rated: game.rated,
        sighted: showBoard,
      },
      { skipConfirm: true }
    );
  }, [config, game, lastPlayed, showBoard, startGameWithConfig]);

  const handleRunReview = useCallback(
    async (force = false, gameIdOverride?: string) => {
      const targetId = gameIdOverride ?? game?.id;
      if (!targetId || reviewLoading) return;
      setReviewLoading(true);
      setReviewError("");
      setRetryFeedback(null);
      setHintShown(false);
      setPendingPromo(null);
      try {
        const nextReview = await runGameReview(targetId, force);
        setReview(nextReview);
        setReviewPly(null);
        setRightTab("review");
        if (nextReview.scorecard) {
          setScorecardOpen(true);
        }
        if (nextReview.mistakes.length > 0) {
          const firstPending = nextReview.mistakes.findIndex((m) => m.status === "pending");
          setActiveMistakeIdx(firstPending >= 0 ? firstPending : 0);
          setReviewSubMode("quiz");
        } else {
          setActiveMistakeIdx(null);
          setReviewSubMode("walkthrough");
        }
      } catch (err) {
        setReviewError(err instanceof Error ? err.message : "Stockfish review failed.");
      } finally {
        setReviewLoading(false);
      }
    },
    [game?.id, reviewLoading]
  );

  const handleReviewTryMove = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed || !game || !review || activeMistakeIdx === null || reviewLoading) return;
      const mistake = review.mistakes[activeMistakeIdx];
      if (!mistake || mistake.status !== "pending") return;
      setReviewLoading(true);
      setReviewError("");
      setPendingPromo(null);
      try {
        const { result, review: updated } = await tryReviewMove(game.id, mistake.id, trimmed);
        setReview(updated);
        setReviewMoveText("");
        setRetryFeedback({ correct: result.correct, message: result.message });
        if (result.correct) {
          playSound(soundForSan(result.move_san), soundEnabled);
        } else {
          playSound("illegal", soundEnabled);
          setBoardResetKey((k) => k + 1);
        }
      } catch (err) {
        playSound("illegal", soundEnabled);
        setReviewError(err instanceof Error ? err.message : "Illegal move.");
        setBoardResetKey((k) => k + 1);
      } finally {
        setReviewLoading(false);
      }
    },
    [activeMistakeIdx, game, review, reviewLoading, soundEnabled]
  );

  const handleReviewReveal = useCallback(async () => {
    if (!game || !review || activeMistakeIdx === null || reviewLoading) return;
    const mistake = review.mistakes[activeMistakeIdx];
    if (!mistake) return;
    setReviewLoading(true);
    setReviewError("");
    try {
      const updated = await revealReviewMove(game.id, mistake.id);
      setReview(updated);
      setRetryFeedback(null);
    } catch (err) {
      setReviewError(err instanceof Error ? err.message : "Failed to reveal.");
    } finally {
      setReviewLoading(false);
    }
  }, [activeMistakeIdx, game, review, reviewLoading]);

  const handleImport = useCallback(
    async (rawText?: string) => {
      const text = (rawText ?? importText).trim();
      if (!text) return;
      if (game && !game.is_over && game.moves.length > 0) {
        const ok = window.confirm(
          "Load this PGN/FEN? Your current game is already saved in Saved Games."
        );
        if (!ok) return;
      }
      setBusy(true);
      setError("");
      setPgnCopied(false);
      setSaveNotice("");
      setSavingOpen(false);
      setFlipped(false);
      clearPeekTimer();
      clearReplyTimer();
      setPeeking(false);
      try {
        const next = looksLikeFen(text)
          ? await createGame({
              player_color: config.playerColor,
              target_elo: config.autoElo ? undefined : config.targetElo,
              sighted: showBoard,
              starting_fen: text,
              rated: false,
            })
          : await importPgn({
              pgn: text,
              player_color: config.playerColor,
              target_elo: config.autoElo ? undefined : config.targetElo,
              sighted: showBoard,
              rated: false,
            });
        setMoveText("");
        setRightTab("notation");
        setImportText("");
        onChangeView("play");
        applyWithReplyDelay(next);
        void refreshSavedGames();
      } catch (err) {
        playSound("illegal", soundEnabled);
        setError(err instanceof Error ? err.message : "Failed to import PGN/FEN.");
      } finally {
        setBusy(false);
      }
    },
    [
      applyWithReplyDelay,
      clearPeekTimer,
      clearReplyTimer,
      config.autoElo,
      config.playerColor,
      config.targetElo,
      game,
      importText,
      onChangeView,
      refreshSavedGames,
      showBoard,
      soundEnabled,
    ]
  );

  // Position the finished game is showing (final position, or an earlier ply).
  const gameViewFen = game
    ? viewPly !== null && viewPly < game.ply_fens.length - 1
      ? (game.ply_fens[viewPly] ?? game.fen)
      : game.fen
    : "";
  const freePlayActive = Boolean(game?.is_over) && view === "play";

  const freePlayMove = useCallback(
    async (raw: string) => {
      const top = freeLine[freeLine.length - 1];
      const fromFen = top ? top.fen : gameViewFen;
      if (!fromFen) return;
      try {
        const next = await analysisMove(fromFen, raw);
        setFreeLine((line) => [...line, next]);
        setMoveText("");
        setError("");
        setPendingPromo(null);
        playSound(soundForSan(next.san ?? ""), soundEnabled);
      } catch (err) {
        playSound("illegal", soundEnabled);
        setError(err instanceof Error ? err.message : "Illegal move.");
        setBoardResetKey((k) => k + 1);
      }
    },
    [freeLine, gameViewFen, soundEnabled]
  );

  // Fetch legal moves for the game position free play would start from.
  useEffect(() => {
    if (!freePlayActive || !gameViewFen) {
      setFreeRoot(null);
      return;
    }
    let cancelled = false;
    void analysisMove(gameViewFen)
      .then((pos) => {
        if (!cancelled) setFreeRoot(pos);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [freePlayActive, gameViewFen]);

  // Changing game or stepping through the game drops the free-play line.
  useEffect(() => {
    setFreeLine([]);
  }, [game?.id, viewPly]);

  const submitMove = useCallback(
    async (raw: string) => {
      const trimmed = raw.trim();
      if (!trimmed) return;
      const lower = trimmed.toLowerCase();
      if (lower === "night mode") {
        onSetNightMode(true);
        setMoveText("");
        return;
      }
      if (lower === "day mode" || lower === "light mode") {
        onSetNightMode(false);
        setMoveText("");
        return;
      }
      if (game?.is_over) {
        void freePlayMove(trimmed);
        return;
      }
      if (!game || busy || waitingReply) return;
      const elapsedMs =
        game.time_control_seconds > 0 && game.moves.length >= 1
          ? Math.max(0, Date.now() - turnStartedAtRef.current)
          : undefined;

      setBusy(true);
      setError("");
      setSaveNotice("");
      setPendingPromo(null);
      setConfirmingResign(false);
      try {
        const next = await playMove(game.id, trimmed, {
          elapsed_ms: elapsedMs,
          opponent_delay_ms: replyDelayMs,
          bot_resign_pct: config.botResignPct,
        });
        setMoveText("");
        applyWithReplyDelay(next);
        void refreshSavedGames();
        if (next.is_over) {
          void refreshProfile();
        }
      } catch (err) {
        playSound("illegal", soundEnabled);
        setError(err instanceof Error ? err.message : "Illegal move.");
        setBoardResetKey((k) => k + 1);
      } finally {
        setBusy(false);
      }
    },
    [
      applyWithReplyDelay,
      busy,
      config,
      game,
      onSetNightMode,
      refreshProfile,
      refreshSavedGames,
      replyDelayMs,
      freePlayMove,
      soundEnabled,
      waitingReply,
    ]
  );

  const handleBoardDragMove = useCallback(
    (uci: string) => {
      if (!game) return;
      if (game.is_over && !inReviewTab) {
        const pos = freeLine[freeLine.length - 1] ?? freeRoot;
        if (pos?.promotion_dests.includes(uci)) {
          setPendingPromo(uci);
          return;
        }
        void freePlayMove(uci);
        return;
      }
      if (inReviewQuiz && activeMistake) {
        if (activeMistake.promotion_dests.includes(uci)) {
          setPendingPromo(uci);
          return;
        }
        void handleReviewTryMove(uci);
        return;
      }
      if (game.promotion_dests.includes(uci)) {
        setPendingPromo(uci);
        return;
      }
      void submitMove(uci);
    },
    [
      activeMistake,
      freeLine,
      freePlayMove,
      freeRoot,
      game,
      handleReviewTryMove,
      inReviewQuiz,
      inReviewTab,
      submitMove,
    ]
  );

  const handlePeek = useCallback(async () => {
    if (!game || game.is_over || showBoard || busy || waitingReply) return;
    setError("");
    try {
      const next = await peekBoard(game.id);
      setActiveGame(next);
      setPeeking(true);
      clearPeekTimer();
      peekTimerRef.current = window.setTimeout(() => {
        setPeeking(false);
        peekTimerRef.current = null;
      }, 3000);
      void refreshSavedGames();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Peek failed.");
    }
  }, [
    busy,
    clearPeekTimer,
    game,
    refreshSavedGames,
    setActiveGame,
    showBoard,
    waitingReply,
  ]);

  const handleUndo = useCallback(async () => {
    if (!game || game.is_over || busy) return;
    clearReplyTimer();
    setBusy(true);
    setError("");
    try {
      const next = await undoMove(game.id);
      setActiveGame(next);
      setLastMoveSpoken(next.moves[next.moves.length - 1] || "");
      void refreshSavedGames();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cannot undo.");
    } finally {
      setBusy(false);
    }
  }, [busy, clearReplyTimer, game, refreshSavedGames, setActiveGame]);

  const handleResignConfirmed = useCallback(async () => {
    if (!game || game.is_over || busy) return;
    clearReplyTimer();
    setBusy(true);
    setError("");
    setConfirmingResign(false);
    try {
      const next = await resignGame(game.id);
      setActiveGame(next);
      playSound("gameOver", soundEnabled);
      void refreshSavedGames();
      void refreshProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Resign failed.");
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    clearReplyTimer,
    game,
    refreshProfile,
    refreshSavedGames,
    setActiveGame,
    soundEnabled,
  ]);

  const handleAbort = useCallback(async () => {
    if (!game || !game.can_abort || busy) return;
    clearReplyTimer();
    setBusy(true);
    setError("");
    try {
      const next = await abortGame(game.id);
      setActiveGame(next);
      void refreshSavedGames();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cannot abort game.");
    } finally {
      setBusy(false);
    }
  }, [busy, clearReplyTimer, game, refreshSavedGames, setActiveGame]);

  const handleClaimDraw = useCallback(async () => {
    if (!game || game.is_over || !game.can_claim_draw || busy) return;
    clearReplyTimer();
    setBusy(true);
    setError("");
    try {
      const next = await claimDraw(game.id);
      setActiveGame(next);
      playSound("gameOver", soundEnabled);
      void refreshSavedGames();
      void refreshProfile();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Cannot claim draw.");
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    clearReplyTimer,
    game,
    refreshProfile,
    refreshSavedGames,
    setActiveGame,
    soundEnabled,
  ]);

  const handleSaveGame = useCallback(async () => {
    if (!game || busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await saveGame(game.id, saveName);
      setActiveGame(updated);
      setSavingOpen(false);
      setSaveNotice(updated.name ? `saved "${updated.name}"` : "saved");
      void refreshSavedGames();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  }, [busy, game, refreshSavedGames, saveName, setActiveGame]);

  const handleLoadGame = useCallback(
    async (gameId: string, openReview = false) => {
      clearPeekTimer();
      clearReplyTimer();
      setPeeking(false);
      setFlipped(false);
      setBusy(true);
      setError("");
      setSaveNotice("");
      setSavingOpen(false);
      setPgnCopied(false);
      try {
        const loaded = await getGame(gameId);
        setActiveGame(loaded);
        setShowBoard(loaded.sighted);
        setBoardResetKey((k) => k + 1);
        onChangeView("play");
        setLastMoveSpoken(loaded.moves[loaded.moves.length - 1] || "");
        if (openReview) {
          setRightTab("review");
          void handleRunReview(false, loaded.id);
        } else {
          setRightTab("notation");
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load game.");
      } finally {
        setBusy(false);
      }
    },
    [clearPeekTimer, clearReplyTimer, handleRunReview, onChangeView, setActiveGame]
  );

  const handleSaveElo = useCallback(async (rating: number) => {
    const updated = await updateProfile({ rating });
    setProfile(updated);
    setError("");
  }, []);

  const handleDeleteGame = useCallback(
    async (gameId: string) => {
      setError("");
      try {
        await deleteGame(gameId);
        if (game?.id === gameId) {
          clearPeekTimer();
          clearReplyTimer();
          setActiveGame(null);
          setLastMoveSpoken("");
        }
        void refreshSavedGames();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to delete game.");
      }
    },
    [clearPeekTimer, clearReplyTimer, game?.id, refreshSavedGames, setActiveGame]
  );

  const isLocked = busy || waitingReply;
  const boardVisible = Boolean(game && (inReviewTab || showBoard || peeking || game.is_over));
  const canStepMoves = Boolean(
    game && (inReviewTab || showBoard || game.is_over) && game.ply_fens.length > 1
  );
  const activePly = viewPly === null ? maxPly : Math.min(viewPly, maxPly);
  const isViewingHistory = viewPly !== null && activePly < maxPly;

  const stepReviewPly = useCallback(
    (delta: number) => {
      setReviewPly((cur) => {
        const base =
          cur !== null
            ? cur
            : activeMistake
              ? Math.max(0, activeMistake.ply - 1)
              : maxPly;
        return Math.max(0, Math.min(maxPly, base + delta));
      });
    },
    [activeMistake, maxPly]
  );

  const selectMistake = useCallback((idx: number) => {
    setActiveMistakeIdx(idx);
    setReviewSubMode("quiz");
    setReviewPly(null);
    setHintShown(false);
    setRetryFeedback(null);
    setReviewError("");
    setBoardResetKey((k) => k + 1);
  }, []);

  // Global keyboard shortcuts (when on the Play board view)
  useEffect(() => {
    if (view !== "play") return;
    function onKeyDown(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Type-anywhere: a move character starts typing into the move box.
      // Shortcuts that remain: p/P peek, lowercase r repeat, uppercase F flip.
      if (
        game &&
        !inReviewTab &&
        /^[a-hNBRQKOo0-8x=+#-]$/.test(e.key)
      ) {
        e.preventDefault();
        setRightTab("notation");
        setMoveText((prev) => prev + e.key);
        window.setTimeout(() => moveInputRef.current?.focus(), 0);
        return;
      }
      if (freeLine.length > 0 && !inReviewTab && e.key === "ArrowLeft") {
        e.preventDefault();
        setFreeLine((line) => line.slice(0, -1));
        return;
      }
      if (freeLine.length > 0 && !inReviewTab && e.key === "Escape") {
        e.preventDefault();
        setFreeLine([]);
        return;
      }
      if (e.key === "p" || e.key === "P") {
        e.preventDefault();
        void handlePeek();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        if (game && game.moves.length > 0) {
          setLastMoveSpoken(game.moves[game.moves.length - 1]);
        }
      } else if (e.key === "F") {
        if (boardVisible) {
          e.preventDefault();
          setFlipped((v) => !v);
        }
      } else if (inReviewTab && e.key === "ArrowLeft") {
        e.preventDefault();
        stepReviewPly(-1);
      } else if (inReviewTab && e.key === "ArrowRight") {
        e.preventDefault();
        stepReviewPly(1);
      } else if (inReviewTab && e.key === "Home") {
        e.preventDefault();
        setReviewPly(0);
      } else if (inReviewTab && e.key === "End") {
        e.preventDefault();
        setReviewPly(maxPly);
      } else if (
        inReviewTab &&
        review &&
        review.mistakes.length > 0 &&
        (e.key === "ArrowUp" || e.key === "ArrowDown")
      ) {
        e.preventDefault();
        const total = review.mistakes.length;
        const cur = activeMistakeIdx ?? 0;
        const next =
          e.key === "ArrowDown" ? (cur + 1) % total : (cur - 1 + total) % total;
        selectMistake(next);
      } else if (canStepMoves && e.key === "ArrowLeft") {
        e.preventDefault();
        setViewPly((cur) => Math.max(0, (cur ?? maxPly) - 1));
      } else if (canStepMoves && e.key === "ArrowRight") {
        e.preventDefault();
        setViewPly((cur) => {
          if (cur === null) return null;
          const next = cur + 1;
          return next >= maxPly ? null : next;
        });
      } else if (canStepMoves && e.key === "Home") {
        e.preventDefault();
        setViewPly(0);
      } else if (canStepMoves && e.key === "End") {
        e.preventDefault();
        setViewPly(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeMistakeIdx,
    freeLine.length,
    boardVisible,
    canStepMoves,
    game,
    handlePeek,
    inReviewTab,
    maxPly,
    review,
    selectMistake,
    stepReviewPly,
    view,
  ]);

  useEffect(() => {
    if (view === "play" && viewPly === null && moveListRef.current) {
      moveListRef.current.scrollTop = moveListRef.current.scrollHeight;
    }
  }, [game?.moves.length, view, viewPly]);

  if (loadingInitial) {
    return (
      <div className="w-full max-w-[1340px] mx-auto py-8 text-center text-[var(--page-muted)]">
        loading...
      </div>
    );
  }

  // HOME LOBBY VIEW
  if (view === "home") {
    return (
      <Home
        profile={profile}
        activeGame={game}
        savedGames={savedGames}
        config={config}
        lastPlayed={lastPlayed}
        soundEnabled={soundEnabled}
        busy={busy}
        error={error}
        onChangeConfig={setConfig}
        onChangeSound={setSoundEnabled}
        onStartGame={(cfg) => void startGameWithConfig(cfg)}
        onResumeActive={() => onChangeView("play")}
        onOpenGame={(id, openRev) => void handleLoadGame(id, openRev)}
        onOpenGamesTab={() => {
          setRightTab("games");
          onChangeView("play");
        }}
        onSaveElo={handleSaveElo}
      />
    );
  }

  // ACTIVE PLAY / BOARD VIEW
  const freeTop = freePlayActive && !inReviewTab ? freeLine[freeLine.length - 1] : undefined;
  const freePos = freePlayActive && !inReviewTab ? (freeTop ?? freeRoot) : null;
  const canDragPieces = freePos
    ? !freePos.is_over
    : inReviewQuiz
    ? Boolean(activeMistake && activeMistake.status === "pending" && !reviewLoading)
    : inReviewTab
      ? false
      : Boolean(
          game &&
            showBoard &&
            !isViewingHistory &&
            !game.is_over &&
            !isLocked &&
            game.turn === game.player_color
        );

  const displayedFen = freeTop
    ? freeTop.fen
    : inReviewQuiz && activeMistake
    ? activeMistake.fen
    : inReviewTab && game
      ? (game.ply_fens[currentReviewPly] ?? game.fen)
      : game && isViewingHistory
        ? (game.ply_fens[activePly] ?? game.fen)
        : (game?.fen ?? "");
  const displayedLastMove = freeTop
    ? freeTop.last_move
    : inReviewQuiz && activeMistake
    ? activeMistake.last_move
    : inReviewTab && game
      ? (game.ply_last_moves[currentReviewPly] ?? null)
      : game && isViewingHistory
        ? (game.ply_last_moves[activePly] ?? null)
        : (game?.last_move ?? null);
  const displayedTurn: Color = freePos
    ? freePos.turn
    : inReviewQuiz
    ? (game?.player_color ?? "white")
    : (game?.turn ?? "white");
  const displayedLegalDests = freePos
    ? freePos.legal_dests
    : inReviewQuiz && activeMistake
    ? activeMistake.legal_dests
    : inReviewTab
      ? {}
      : (game?.legal_dests ?? {});
  const displayedInCheck = freePos
    ? freePos.in_check
    : inReviewQuiz && activeMistake
    ? activeMistake.in_check
    : inReviewTab
      ? false
      : Boolean(game && !isViewingHistory && game.in_check);

  const boardOrientation: Color = game
    ? flipped
      ? game.player_color === "white"
        ? "black"
        : "white"
      : game.player_color
    : "white";

  const topColor: Color = boardOrientation === "white" ? "black" : "white";
  const bottomColor: Color = boardOrientation;

  const renderPlayerBar = (side: Color) => {
    if (!game) return null;
    const isPlayer = side === game.player_color;
    const name = isPlayer ? "You" : "Maia-3";
    const elo = isPlayer ? (profile?.rating ?? 1200) : game.target_elo;
    const captured =
      side === "white"
        ? game.material.captured_by_white
        : game.material.captured_by_black;
    const adv = side === "white" ? game.material.diff : -game.material.diff;
    const hasClock = game.time_control_seconds > 0;
    const clockMs = side === "white" ? whiteClockMs : blackClockMs;
    const isTurn = !game.is_over && !inReviewQuiz && game.turn === side;
    const isLow = clockMs !== null && clockMs <= 30000;

    return (
      <div className="w-full win-raised px-2.5 py-1.5 flex items-center justify-between gap-2 text-[12px]">
        <div className="flex items-center gap-2 min-w-0">
          {/* Side color square */}
          <span
            className="w-3.5 h-3.5 shrink-0 border border-black inline-block"
            style={{
              backgroundColor: side === "white" ? "#f4f4f2" : "#1f1f1f",
            }}
            title={side === "white" ? "White pieces" : "Black pieces"}
          />
          <span className="font-bold text-[13px] text-black shrink-0">
            {name}
          </span>
          <span className="font-mono text-[12px] win-muted shrink-0">
            ({elo})
          </span>
          {isPlayer && (
            <span className="win-sunken-face px-1.5 py-0 text-[10px] font-mono text-black shrink-0">
              {game.rated ? "RATED" : "PRACTICE"}
            </span>
          )}
          {boardVisible && captured.length > 0 && (
            <span className="font-mono text-[11px] win-muted truncate">
              {captured.join("")}
              {adv > 0 && (
                <strong className="ml-1 text-black">+{adv}</strong>
              )}
            </span>
          )}
        </div>

        {hasClock ? (
          <div
            className={`font-mono text-[15px] font-bold px-2.5 py-0.5 min-w-[74px] text-center shrink-0 ${
              isTurn
                ? isLow
                  ? "bg-[#b91c1c] text-white"
                  : "bg-[#000080] text-white"
                : "win-sunken"
            }`}
            title={isTurn ? "Clock running" : "Clock paused"}
          >
            {formatClockMs(clockMs)}
          </div>
        ) : (
          <div
            className={`font-mono text-[11px] px-2 py-0.5 shrink-0 ${
              isTurn
                ? "bg-[#000080] text-white font-bold"
                : "win-sunken-face win-muted"
            }`}
          >
            {isTurn ? "to move" : game.is_over ? game.result : "waiting"}
          </div>
        )}
      </div>
    );
  };

  const moveRows = game ? buildMoveRows(game.moves) : [];

  return (
    <div className="flex flex-col items-center">
      {/* Clean, minimal in-game strip */}
      <div className="w-full max-w-[1340px] pb-1.5 border-b border-[var(--page-border)] flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => onChangeView("home")}>← New Game Lobby</Button>
          {game && (
            <span className="text-[var(--page-muted)]">
              {formatTimeControl(game.time_control_seconds, game.increment_seconds)} ·{" "}
              {game.rated ? "Rated" : "Practice"} · vs Maia-3 ({game.target_elo})
              {isLocked && " · thinking..."}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          <Checkbox
            label="Board visible"
            checked={showBoard}
            onChange={(e) => setShowBoard(e.target.checked)}
          />
          <Checkbox
            label="Sound"
            checked={soundEnabled}
            onChange={(e) => setSoundEnabled(e.target.checked)}
          />
        </div>
      </div>

      {/* Main two-column Chess.com-style dashboard */}
      <div className="mt-2 w-full max-w-[1340px] flex flex-col lg:flex-row items-center lg:items-start justify-center gap-5">
        {/* Left column: Top player bar + Board Window + Bottom player bar */}
        <div className="flex flex-col items-center gap-1 relative">
          {/* Promotion overlay */}
          {pendingPromo && (
            <div className="absolute top-14 left-1/2 -translate-x-1/2 z-20 win-raised px-3 py-2 flex items-center gap-2 text-[12px]">
              <span className="font-bold">Promote to:</span>
              {PROMO_OPTIONS.map((p) => (
                <Button
                  key={p.code}
                  onClick={() => {
                    const move = `${pendingPromo}${p.code}`;
                    if (inReviewQuiz) {
                      void handleReviewTryMove(move);
                    } else {
                      void submitMove(move);
                    }
                  }}
                >
                  {p.label}
                </Button>
              ))}
              <Button
                onClick={() => {
                  setPendingPromo(null);
                  setBoardResetKey((k) => k + 1);
                }}
              >
                Cancel
              </Button>
            </div>
          )}

          {/* Top player bar (Opponent by default) */}
          <div className="w-full">{renderPlayerBar(topColor)}</div>

          <Window
            title={
              !game
                ? "no active game"
                : inReviewQuiz && activeMistake
                  ? `review quiz — move ${activeMistake.move_number} (${activeMistake.severity})`
                  : inReviewTab
                    ? `game review — ply ${currentReviewPly}/${maxPly}`
                    : peeking
                      ? "board (peeking 3s)"
                      : game.name || `${game.player_color} vs maia3 (${game.target_elo})`
            }
            right={
              !game
                ? "idle"
                : inReviewQuiz && activeMistake
                  ? `find better than ${activeMistake.played_san}`
                  : inReviewTab
                    ? currentReviewPly > 0
                      ? `after ${game.moves[currentReviewPly - 1]}`
                      : "start position"
                    : isViewingHistory
                      ? `ply ${activePly}/${maxPly}`
                      : game.is_over
                        ? game.result
                        : `move ${game.fullmove_number} · ${game.turn} to move`
            }
          >
            {!game ? (
              <div className="board-slot win-sunken-panel flex flex-col items-center justify-center text-center p-4">
                <div className="font-bold text-[15px]">No game loaded</div>
                <div className="mt-1 text-[12px] text-[var(--page-muted)]">
                  Start a new game from the lobby or open one from the Games tab.
                </div>
                <div className="mt-4">
                  <Button onClick={() => onChangeView("home")} className="font-bold">
                    Go to New Game Lobby
                  </Button>
                </div>
              </div>
            ) : boardVisible ? (
              <div className="flex items-stretch gap-1.5">
                {showEvalBar && (
                  <EvalBar
                    evaluation={positionEval}
                    orientation={boardOrientation}
                  />
                )}
                <Board
                  fen={displayedFen}
                  orientation={boardOrientation}
                  turn={displayedTurn}
                  legalDests={displayedLegalDests}
                  lastMove={displayedLastMove}
                  inCheck={displayedInCheck}
                  interactive={canDragPieces}
                  resetKey={boardResetKey}
                  onMove={handleBoardDragMove}
                />
              </div>
            ) : (
              <div className="board-slot win-sunken-panel flex flex-col items-center justify-center text-center p-4">
                <div className="font-bold text-[15px]">Blindfold mode — board hidden</div>
                <div className="mt-1 text-[12px] text-[var(--page-muted)]">
                  Playing {game.player_color} vs Maia-3 ({game.target_elo})
                </div>
                {game.moves.length > 0 && (
                  <div className="mt-4 font-mono text-[16px]">
                    Last move: {game.moves[game.moves.length - 1]}
                    {game.in_check ? " (check)" : ""}
                  </div>
                )}
                <div className="mt-4">
                  <Button onClick={handlePeek} disabled={isLocked || game.is_over}>
                    Peek Board for 3s (P)
                  </Button>
                </div>
              </div>
            )}
          </Window>

          {/* Bottom player bar (You by default) */}
          <div className="w-full">{renderPlayerBar(bottomColor)}</div>
        </div>

        {/* Right column: Fixed-height tabbed dashboard panel */}
        <div className="w-full max-w-[600px] lg:w-[460px] flex flex-col">
          <Window
            title={
              rightTab === "notation"
                ? "game & notation"
                : rightTab === "review"
                  ? "stockfish review"
                  : rightTab === "games"
                    ? `saved games (${savedGames.length})`
                    : "import pgn / fen"
            }
            right={
              rightTab === "notation"
                ? `${game?.moves.length ?? 0} plies`
                : rightTab === "review" && review
                  ? `${review.solved}/${review.total} fixed`
                  : rightTab === "games" && savedGames.length > 0
                    ? (
                        <a
                          href="/api/games/export.pgn"
                          download="capablanca-games.pgn"
                          className="!text-white"
                        >
                          export all .pgn
                        </a>
                      )
                    : undefined
            }
            className="flex flex-col side-panel-height"
            bodyClassName="flex-1 min-h-0 flex flex-col"
          >
            {/* Panel tabs */}
            <div className="grid grid-cols-4 gap-1 mb-2 shrink-0">
              <Button
                size="sm"
                variant={rightTab === "notation" ? "active" : "default"}
                onClick={() => setRightTab("notation")}
              >
                Notation
              </Button>
              <Button
                size="sm"
                variant={rightTab === "review" ? "active" : "default"}
                onClick={() => setRightTab("review")}
              >
                Review{review && review.total > 0 ? ` ${review.solved}/${review.total}` : ""}
              </Button>
              <Button
                size="sm"
                variant={rightTab === "games" ? "active" : "default"}
                onClick={() => setRightTab("games")}
              >
                Games ({savedGames.length})
              </Button>
              <Button
                size="sm"
                variant={rightTab === "import" ? "active" : "default"}
                onClick={() => setRightTab("import")}
              >
                Import
              </Button>
            </div>

            {rightTab === "notation" && (
              <div className="flex-1 min-h-0 flex flex-col">
                {/* Move input */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitMove(moveText);
                  }}
                  className="flex items-center gap-1.5 mb-1.5 shrink-0"
                >
                  <TextInput
                    ref={moveInputRef}
                    value={moveText}
                    onChange={(e) => setMoveText(e.target.value)}
                    placeholder="Type move (e.g. e4, Nf3, O-O)"
                    disabled={!game}
                    className="flex-1 min-w-0 font-mono"
                    autoComplete="off"
                  />
                  <Button
                    type="submit"
                    disabled={!game || (isLocked && !game.is_over) || !moveText.trim()}
                  >
                    Play Move
                  </Button>
                </form>

                {error && (
                  <div className="mb-1.5 text-[var(--error-fg)] text-[12px] shrink-0">
                    error: {error}
                  </div>
                )}

                {/* Vertical two-column move list */}
                <div
                  ref={moveListRef}
                  className="win-sunken-panel font-mono text-[13px] flex-1 min-h-0 overflow-y-auto"
                >
                  {!game ? (
                    <div className="p-2 text-[var(--page-muted)] text-[12px]">
                      Start a game from New Game Lobby or open one from Games.
                    </div>
                  ) : moveRows.length === 0 ? (
                    <div className="p-2 text-[var(--page-muted)] text-[12px]">
                      No moves yet.
                    </div>
                  ) : (
                    <table className="w-full border-collapse">
                      <tbody>
                        {moveRows.map((row, idx) => (
                          <tr
                            key={row.num}
                            className={
                              idx % 2 === 1 ? "bg-[var(--panel-subtle-bg)]" : ""
                            }
                          >
                            <td className="w-10 px-2 py-0.5 text-right text-[var(--page-muted)] select-none">
                              {row.num}.
                            </td>
                            <td className="w-1/2 px-1 py-0.5">
                              <button
                                type="button"
                                disabled={!canStepMoves}
                                onClick={() =>
                                  setViewPly(
                                    row.white.ply === maxPly ? null : row.white.ply
                                  )
                                }
                                className={`w-full text-left border-0 px-1.5 py-0.5 font-mono text-[13px] ${
                                  canStepMoves
                                    ? "cursor-pointer"
                                    : "cursor-default"
                                } ${
                                  activePly === row.white.ply
                                    ? "bg-[#000080] text-white font-bold"
                                    : canStepMoves
                                      ? "bg-transparent text-inherit hover:bg-[var(--page-border)]/40"
                                      : "bg-transparent text-inherit"
                                }`}
                              >
                                {row.white.san}
                              </button>
                            </td>
                            <td className="w-1/2 px-1 py-0.5">
                              {row.black && (
                                <button
                                  type="button"
                                  disabled={!canStepMoves}
                                  onClick={() =>
                                    setViewPly(
                                      row.black!.ply === maxPly
                                        ? null
                                        : row.black!.ply
                                    )
                                  }
                                  className={`w-full text-left border-0 px-1.5 py-0.5 font-mono text-[13px] ${
                                    canStepMoves
                                      ? "cursor-pointer"
                                      : "cursor-default"
                                  } ${
                                    activePly === row.black.ply
                                      ? "bg-[#000080] text-white font-bold"
                                      : canStepMoves
                                        ? "bg-transparent text-inherit hover:bg-[var(--page-border)]/40"
                                        : "bg-transparent text-inherit"
                                  }`}
                                >
                                  {row.black.san}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>

                {/* Clear game-over banner with Review, Rematch, New Game, PGN */}
                {game?.is_over && (
                  <div className="mt-1.5 p-2 win-group text-[12px] shrink-0 flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <strong>{formatResultHeadline(game)}</strong>
                      {game.rating_after !== null && game.rating_before !== null && (
                        <span className="font-mono text-[11px]">
                          Elo {game.rating_before}→{game.rating_after} (
                          {(game.rating_delta ?? 0) >= 0 ? "+" : ""}
                          {game.rating_delta})
                        </span>
                      )}
                    </div>
                    <div className="text-[11px]">
                      {freeLine.length === 0 ? (
                        <span className="win-muted">
                          Board is free: move either side to explore. Arrows step through the game.
                        </span>
                      ) : (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono">
                            Free play: {freeLine.map((p) => p.san).join(" ")}
                          </span>
                          <Button size="sm" onClick={() => setFreeLine((l) => l.slice(0, -1))}>
                            Undo (←)
                          </Button>
                          <Button size="sm" onClick={() => setFreeLine([])}>
                            Back to game (Esc)
                          </Button>
                        </div>
                      )}
                    </div>
                    <div className="text-[11px] win-muted">
                      Assists: {game.assist_total}
                      {game.first_peek_move ? ` · First peek: move ${game.first_peek_move}` : ""}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {game.moves.length > 0 && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            setRightTab("review");
                            if (!review) void handleRunReview(false);
                          }}
                          disabled={reviewLoading}
                        >
                          {reviewLoading ? "Analyzing..." : "Review with Stockfish"}
                        </Button>
                      )}
                      <Button size="sm" onClick={handleRematch} disabled={busy}>
                        Rematch
                      </Button>
                      <Button size="sm" onClick={() => onChangeView("home")}>
                        New Game
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          void navigator.clipboard.writeText(game.pgn);
                          setPgnCopied(true);
                        }}
                      >
                        {pgnCopied ? "PGN Copied" : "Copy PGN"}
                      </Button>
                      <Button size="sm" onClick={() => downloadPgnFile(game)}>
                        Download .pgn
                      </Button>
                    </div>
                  </div>
                )}

                {/* Clearly labeled move-stepping bar */}
                {canStepMoves && (
                  <div className="mt-1.5 grid grid-cols-4 gap-1 shrink-0">
                    <Button
                      size="sm"
                      onClick={() => setViewPly(0)}
                      disabled={activePly === 0}
                      title="Jump to start position (Home)"
                    >
                      |&lt; First
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => setViewPly(Math.max(0, activePly - 1))}
                      disabled={activePly === 0}
                      title="Previous move (Left arrow)"
                    >
                      &lt; Prev
                    </Button>
                    <Button
                      size="sm"
                      onClick={() =>
                        setViewPly(activePly + 1 >= maxPly ? null : activePly + 1)
                      }
                      disabled={!isViewingHistory}
                      title="Next move (Right arrow)"
                    >
                      Next &gt;
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => setViewPly(null)}
                      disabled={!isViewingHistory}
                      title="Jump to live position (End)"
                    >
                      Live &gt;|
                    </Button>
                  </div>
                )}

                {/* Clearly labeled game action controls + two-step Resign / Abort */}
                {game && !game.is_over && (
                  <div className="mt-1.5 pt-1.5 border-t border-[var(--color-win-shadow)] flex flex-col gap-1.5 shrink-0">
                    <div className="flex flex-wrap items-center justify-center gap-1">
                      {!showBoard && (
                        <Button
                          size="sm"
                          onClick={handlePeek}
                          disabled={isLocked}
                          title="Show board for 3 seconds (shortcut: P)"
                        >
                          Peek Board (P)
                        </Button>
                      )}
                      {boardVisible && (
                        <Button
                          size="sm"
                          onClick={() => setFlipped((v) => !v)}
                          title="Flip board perspective (shortcut: Shift+F)"
                        >
                          Flip Board (F)
                        </Button>
                      )}
                      <Button
                        size="sm"
                        onClick={handleUndo}
                        disabled={busy || game.moves.length === 0}
                        title="Undo your last move"
                      >
                        Undo Move
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          setSaveName(game.name || "");
                          setSavingOpen((open) => !open);
                          setSaveNotice("");
                        }}
                        disabled={busy}
                      >
                        Save Name
                      </Button>
                      {game.can_claim_draw && (
                        <Button size="sm" onClick={handleClaimDraw} disabled={busy}>
                          Claim Draw
                        </Button>
                      )}
                    </div>

                    {/* Clear Resign / Abort bar */}
                    <div className="flex items-center justify-center gap-1.5">
                      {game.can_abort ? (
                        <Button
                          size="sm"
                          onClick={handleAbort}
                          disabled={busy}
                          title="Cancel game before both sides move (no Elo change)"
                        >
                          Abort Game
                        </Button>
                      ) : confirmingResign ? (
                        <>
                          <span className="text-[11px] font-bold text-[#b91c1c]">
                            Resign this game?
                          </span>
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={handleResignConfirmed}
                            disabled={busy}
                          >
                            Confirm Resign
                          </Button>
                          <Button
                            size="sm"
                            onClick={() => setConfirmingResign(false)}
                          >
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => setConfirmingResign(true)}
                          disabled={busy}
                        >
                          Resign Game
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                {savingOpen && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleSaveGame();
                    }}
                    className="mt-1.5 flex items-center gap-1 shrink-0"
                  >
                    <TextInput
                      value={saveName}
                      onChange={(e) => setSaveName(e.target.value)}
                      placeholder="Game name / label"
                      className="flex-1 min-w-0"
                      autoFocus
                    />
                    <Button type="submit" disabled={busy}>
                      Save
                    </Button>
                    <Button onClick={() => setSavingOpen(false)}>Cancel</Button>
                  </form>
                )}

                {saveNotice && (
                  <div className="mt-1 text-center text-[11px] text-black shrink-0">
                    {saveNotice}
                  </div>
                )}
              </div>
            )}

            {rightTab === "review" && (
              <div className="flex-1 min-h-0 flex flex-col gap-2 text-[12px]">
                {!game ? (
                  <div className="win-group p-2 win-muted flex-1">
                    Start or open a game to review your mistakes with Stockfish.
                  </div>
                ) : !review ? (
                  <div className="win-group p-2 flex-1 flex flex-col justify-between">
                    <div>
                      <div className="font-bold mb-1">Retry-your-mistakes quiz</div>
                      <p className="m-0 win-muted leading-snug">
                        Stockfish scans your moves, flags mistakes and blunders, hides
                        the answer, and lets you find the better move on your own.
                      </p>
                      {reviewError && (
                        <div className="mt-2 text-[#b91c1c]">
                          error: {reviewError}
                        </div>
                      )}
                    </div>
                    <div className="pt-2">
                      <Button
                        onClick={() => void handleRunReview(false)}
                        disabled={reviewLoading || game.moves.length === 0}
                        className="font-bold"
                      >
                        {reviewLoading ? "Analyzing..." : "Analyze with Stockfish"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Review mode & board controls toolbar */}
                    <div className="flex flex-wrap items-center justify-between gap-1 shrink-0">
                      <div className="flex items-center gap-1">
                        <Button
                          size="sm"
                          variant={reviewSubMode === "quiz" ? "active" : "default"}
                          onClick={() => {
                            setReviewSubMode("quiz");
                            setReviewPly(null);
                            setBoardResetKey((k) => k + 1);
                            if (activeMistakeIdx === null && review.mistakes.length > 0) {
                              setActiveMistakeIdx(0);
                            }
                          }}
                          disabled={review.total === 0}
                        >
                          Quiz ({review.solved}/{review.total})
                        </Button>
                        <Button
                          size="sm"
                          variant={reviewSubMode === "walkthrough" ? "active" : "default"}
                          onClick={() => {
                            setReviewSubMode("walkthrough");
                            if (reviewPly === null) {
                              setReviewPly(activeMistake ? activeMistake.ply : 0);
                            }
                          }}
                        >
                          Walkthrough
                        </Button>
                        {review.scorecard && (
                          <Button
                            size="sm"
                            onClick={() => setScorecardOpen(true)}
                            title="Open Stockfish accuracy & move quality scorecard"
                          >
                            Scorecard
                          </Button>
                        )}
                      </div>
                      <Button
                        size="sm"
                        onClick={() => setFlipped((v) => !v)}
                        title="Flip board perspective (shortcut: Shift+F)"
                      >
                        Flip (F)
                      </Button>
                    </div>

                    {/* Summary line with accuracy */}
                    <div className="flex items-center justify-between text-[11px] text-black shrink-0">
                      <span>
                        {review.scorecard ? (
                          <>
                            Acc:{" "}
                            <strong>
                              W {review.scorecard.white.accuracy.toFixed(1)}% · B{" "}
                              {review.scorecard.black.accuracy.toFixed(1)}%
                            </strong>{" "}
                            ·{" "}
                          </>
                        ) : null}
                        {review.total === 0
                          ? "Clean game"
                          : `${review.blunders}?? · ${review.mistakes_count}?`}
                      </span>
                      <a
                        href="#rerun-review"
                        onClick={(e) => {
                          e.preventDefault();
                          void handleRunReview(true);
                        }}
                      >
                        {reviewLoading ? "running..." : "re-analyze"}
                      </a>
                    </div>

                    {/* Arrow-key move stepping bar (works in BOTH Quiz and Walkthrough) */}
                    <div className="grid grid-cols-4 gap-1 shrink-0">
                      <Button
                        size="sm"
                        onClick={() => setReviewPly(0)}
                        disabled={currentReviewPly === 0}
                        title="Start position (Home)"
                      >
                        |&lt; First
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => stepReviewPly(-1)}
                        disabled={currentReviewPly === 0}
                        title="Previous move (Left arrow)"
                      >
                        &lt; Prev
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => stepReviewPly(1)}
                        disabled={currentReviewPly >= maxPly}
                        title="Next move (Right arrow)"
                      >
                        Next &gt;
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => setReviewPly(maxPly)}
                        disabled={currentReviewPly >= maxPly}
                        title="Final position (End)"
                      >
                        Last &gt;|
                      </Button>
                    </div>

                    {reviewSubMode === "quiz" && activeMistake ? (
                      <>
                        {/* Quiz card */}
                        <div className="win-group p-2 shrink-0 flex flex-col gap-1.5">
                          <div className="flex items-baseline justify-between gap-1">
                            <strong>
                              Move {activeMistake.move_number}: played{" "}
                              <span className="font-mono">{activeMistake.played_san}</span>
                            </strong>
                            <span className="font-mono text-[11px] text-[#b91c1c]">
                              {activeMistake.severity} ({activeMistake.eval_before}→
                              {activeMistake.eval_after})
                            </span>
                          </div>

                          {reviewPly !== null ? (
                            <div className="flex flex-wrap items-center justify-between gap-1.5 py-0.5">
                              <span className="text-[11px] win-muted">
                                Viewing ply {currentReviewPly}/{maxPly} (use ←/→ to inspect)
                              </span>
                              <Button
                                onClick={() => setReviewPly(null)}
                                className="font-bold"
                              >
                                Return to Quiz Move
                              </Button>
                            </div>
                          ) : activeMistake.status === "pending" ? (
                            <>
                              <div className="text-[11px] win-muted">
                                Find a better move on the board or type it (←/→ to inspect context):
                              </div>
                              <form
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void handleReviewTryMove(reviewMoveText);
                                }}
                                className="flex items-center gap-1"
                              >
                                <TextInput
                                  value={reviewMoveText}
                                  onChange={(e) => setReviewMoveText(e.target.value)}
                                  placeholder="e.g. Nf3, Bxd5"
                                  disabled={reviewLoading}
                                  className="flex-1 min-w-0 font-mono"
                                  autoComplete="off"
                                />
                                <Button
                                  type="submit"
                                  disabled={reviewLoading || !reviewMoveText.trim()}
                                >
                                  Try Move
                                </Button>
                              </form>
                              <div className="flex flex-wrap items-center gap-1">
                                <Button
                                  onClick={() => setHintShown(true)}
                                  disabled={hintShown}
                                >
                                  Show Hint
                                </Button>
                                <Button
                                  onClick={() => void handleReviewReveal()}
                                  disabled={reviewLoading}
                                >
                                  Reveal Answer
                                </Button>
                              </div>
                              {hintShown && (
                                <div className="text-[11px] text-black">
                                  Hint: {activeMistake.hint}
                                </div>
                              )}
                            </>
                          ) : (
                            <>
                              <div className="font-mono text-[12px]">
                                Best: <strong>{activeMistake.best_san}</strong> (
                                {activeMistake.eval_before})
                              </div>
                              {activeMistake.best_line_san &&
                                activeMistake.best_line_san.length > 0 && (
                                  <div className="font-mono text-[11px] win-muted">
                                    Line: {activeMistake.best_line_san.join(" ")}
                                  </div>
                                )}
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                <Button
                                  onClick={() =>
                                    void startGameWithConfig(
                                      {
                                        ...config,
                                        playerColor: game.player_color,
                                        rated: false,
                                        sighted: showBoard,
                                      },
                                      { skipConfirm: true, startingFen: activeMistake.fen }
                                    )
                                  }
                                  disabled={busy}
                                  title="Start an unrated practice game against Maia-3 from this position"
                                >
                                  Spar from Here
                                </Button>
                              </div>
                            </>
                          )}

                          {/* Prev / Next mistake navigation */}
                          {review.mistakes.length > 1 && (
                            <div className="flex items-center justify-between gap-1 pt-1 border-t border-[var(--color-win-shadow)]">
                              <Button
                                onClick={() => {
                                  const cur = activeMistakeIdx ?? 0;
                                  selectMistake(
                                    (cur - 1 + review.mistakes.length) %
                                      review.mistakes.length
                                  );
                                }}
                                title="Previous mistake (Up arrow)"
                              >
                                ↑ Prev Mistake
                              </Button>
                              <span className="font-mono text-[11px] win-muted">
                                {(activeMistakeIdx ?? 0) + 1} / {review.mistakes.length}
                              </span>
                              <Button
                                onClick={() => {
                                  const cur = activeMistakeIdx ?? 0;
                                  selectMistake((cur + 1) % review.mistakes.length);
                                }}
                                title="Next mistake (Down arrow)"
                              >
                                Next Mistake ↓
                              </Button>
                            </div>
                          )}

                          {retryFeedback && (
                            <div
                              className={`text-[11px] ${
                                retryFeedback.correct
                                  ? "text-[#006400] font-bold"
                                  : "text-[#b91c1c]"
                              }`}
                            >
                              {retryFeedback.message}
                            </div>
                          )}
                          {reviewError && (
                            <div className="text-[11px] text-[#b91c1c]">
                              error: {reviewError}
                            </div>
                          )}
                        </div>

                        {/* Mistakes list */}
                        <div className="win-sunken-panel flex-1 min-h-0 overflow-y-auto p-1.5">
                          <ul className="list-none m-0 p-0 space-y-1">
                            {review.mistakes.map((m, idx) => {
                              const isSelected = idx === activeMistakeIdx;
                              const badge =
                                m.status === "solved"
                                  ? "[ok]"
                                  : m.status === "revealed"
                                    ? "[rev]"
                                    : "[?]";
                              return (
                                <li key={m.id}>
                                  <button
                                    type="button"
                                    onClick={() => selectMistake(idx)}
                                    className={`w-full text-left border-0 px-1.5 py-0.5 cursor-pointer font-mono text-[12px] flex items-center justify-between gap-1 ${
                                      isSelected
                                        ? "bg-[#000080] text-white font-bold"
                                        : "bg-transparent text-inherit hover:bg-[var(--page-border)]/40"
                                    }`}
                                  >
                                    <span>
                                      {badge} m{m.move_number} {m.played_san}
                                    </span>
                                    <span
                                      className={`text-[11px] ${
                                        isSelected ? "text-[#d0d8ff]" : "text-[var(--page-muted)]"
                                      }`}
                                    >
                                      {m.severity} {m.eval_before}→{m.eval_after}
                                    </span>
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      </>
                    ) : (
                      /* Walkthrough sub-mode: step through every ply with eval bar & mistake markers */
                      (() => {
                        const plyMistakeIdx = review.mistakes.findIndex(
                          (m) => m.ply === currentReviewPly
                        );
                        const plyMistake =
                          plyMistakeIdx >= 0 ? review.mistakes[plyMistakeIdx] : null;
                        const currentFen =
                          game.ply_fens[currentReviewPly] ?? game.fen;
                        const mistakeByPly = new Map(
                          review.mistakes.map((m) => [m.ply, m])
                        );
                        return (
                          <>
                            <div className="win-group p-2 shrink-0 flex flex-col gap-1">
                              <div className="flex items-center justify-between gap-1">
                                <strong>
                                  {currentReviewPly === 0
                                    ? "Start position"
                                    : `Ply ${currentReviewPly}: ${game.moves[currentReviewPly - 1]}`}
                                </strong>
                                {positionEval && (
                                  <span className="font-mono text-[11px]">
                                    eval: <strong>{positionEval.eval_text}</strong>
                                  </span>
                                )}
                              </div>
                              {plyMistake && (
                                <div className="text-[11px]">
                                  <span className="text-[#b91c1c] font-bold">
                                    {plyMistake.severity}
                                  </span>{" "}
                                  ({plyMistake.eval_before}→{plyMistake.eval_after})
                                  {plyMistake.best_san && (
                                    <span className="ml-1 font-mono">
                                      · best: <strong>{plyMistake.best_san}</strong>
                                    </span>
                                  )}
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                {plyMistake && (
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    onClick={() => selectMistake(plyMistakeIdx)}
                                  >
                                    Quiz This Mistake
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  onClick={() =>
                                    void startGameWithConfig(
                                      {
                                        ...config,
                                        playerColor: game.player_color,
                                        rated: false,
                                        sighted: true,
                                      },
                                      { skipConfirm: true, startingFen: currentFen }
                                    )
                                  }
                                  disabled={
                                    busy || (currentReviewPly === maxPly && game.is_over)
                                  }
                                  title={
                                    currentReviewPly === maxPly && game.is_over
                                      ? "Position is already game over — step back a move to spar"
                                      : "Start an unrated practice game against Maia-3 from this position"
                                  }
                                >
                                  Spar from Here
                                </Button>
                              </div>
                              {reviewError && (
                                <div className="text-[11px] text-[#b91c1c]">
                                  error: {reviewError}
                                </div>
                              )}
                            </div>

                            {/* Full game notation with mistake markers */}
                            <div className="win-sunken-panel font-mono text-[13px] flex-1 min-h-0 overflow-y-auto">
                              <table className="w-full border-collapse">
                                <tbody>
                                  {moveRows.map((row, idx) => {
                                    const wMistake = mistakeByPly.get(row.white.ply);
                                    const bMistake = row.black
                                      ? mistakeByPly.get(row.black.ply)
                                      : undefined;
                                    return (
                                      <tr
                                        key={row.num}
                                        className={
                                          idx % 2 === 1
                                            ? "bg-[var(--panel-subtle-bg)]"
                                            : ""
                                        }
                                      >
                                        <td className="w-10 px-2 py-0.5 text-right text-[var(--page-muted)] select-none">
                                          {row.num}.
                                        </td>
                                        <td className="w-1/2 px-1 py-0.5">
                                          <button
                                            type="button"
                                            onClick={() => setReviewPly(row.white.ply)}
                                            className={`w-full text-left border-0 px-1.5 py-0.5 font-mono text-[13px] cursor-pointer flex items-center justify-between ${
                                              currentReviewPly === row.white.ply
                                                ? "bg-[#000080] text-white font-bold"
                                                : "bg-transparent text-inherit hover:bg-[var(--page-border)]/40"
                                            }`}
                                          >
                                            <span>{row.white.san}</span>
                                            {wMistake && (
                                              <span
                                                className={`text-[11px] font-bold ${
                                                  currentReviewPly === row.white.ply
                                                    ? "text-[#ffd0d0]"
                                                    : "text-[var(--error-fg)]"
                                                }`}
                                              >
                                                {wMistake.severity === "blunder" ? "??" : "?"}
                                              </span>
                                            )}
                                          </button>
                                        </td>
                                        <td className="w-1/2 px-1 py-0.5">
                                          {row.black && (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                setReviewPly(row.black!.ply)
                                              }
                                              className={`w-full text-left border-0 px-1.5 py-0.5 font-mono text-[13px] cursor-pointer flex items-center justify-between ${
                                                currentReviewPly === row.black.ply
                                                  ? "bg-[#000080] text-white font-bold"
                                                  : "bg-transparent text-inherit hover:bg-[var(--page-border)]/40"
                                              }`}
                                            >
                                              <span>{row.black.san}</span>
                                              {bMistake && (
                                                <span
                                                  className={`text-[11px] font-bold ${
                                                    currentReviewPly === row.black.ply
                                                      ? "text-[#ffd0d0]"
                                                      : "text-[var(--error-fg)]"
                                                  }`}
                                                >
                                                  {bMistake.severity === "blunder"
                                                    ? "??"
                                                    : "?"}
                                                </span>
                                              )}
                                            </button>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </>
                        );
                      })()
                    )}
                  </>
                )}
              </div>
            )}

            {rightTab === "games" && (
              <div className="win-sunken-panel flex-1 min-h-0 overflow-y-auto p-2 text-[12px]">
                {savedGames.length === 0 ? (
                  <div className="text-[var(--page-muted)]">
                    No saved games yet. Games auto-save on every move.
                  </div>
                ) : (
                  <ul className="list-none m-0 p-0 space-y-2">
                    {savedGames.map((g) => {
                      const isCurrent = game?.id === g.id;
                      return (
                        <li
                          key={g.id}
                          className="pb-1.5 border-b border-[var(--page-border)] last:border-b-0"
                        >
                          <div className="flex items-baseline justify-between gap-1">
                            <span className="truncate">
                              <span className="text-[var(--page-muted)]">
                                {formatShortDate(g.updated_at || g.created_at)}
                              </span>{" "}
                              {g.name ? (
                                <strong>{g.name}</strong>
                              ) : (
                                <span>
                                  {g.player_color} vs {g.target_elo}
                                </span>
                              )}
                            </span>
                            {isCurrent && (
                              <span className="text-[11px] text-[var(--page-muted)] shrink-0">
                                [active]
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--page-muted)] mt-0.5">
                            {formatTimeControl(g.time_control_seconds, g.increment_seconds)} ·{" "}
                            {g.rated ? "rated" : "practice"} · {g.plies}p ·{" "}
                            {g.is_over ? g.result : "live"}
                            {g.rating_delta !== null && (
                              <span className="ml-1 font-mono">
                                ({g.rating_delta >= 0 ? "+" : ""}
                                {g.rating_delta})
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px]">
                            {!isCurrent && (
                              <a
                                href={`#game-${g.id}`}
                                onClick={(e) => {
                                  e.preventDefault();
                                  void handleLoadGame(g.id, false);
                                }}
                              >
                                {g.is_over ? "Open" : "Resume"}
                              </a>
                            )}
                            {(g.is_over || !g.rated) && g.plies > 0 && (
                              <a
                                href={`#review-${g.id}`}
                                onClick={(e) => {
                                  e.preventDefault();
                                  void handleLoadGame(g.id, true);
                                }}
                              >
                                Review
                              </a>
                            )}
                            <a
                              href={`#pgn-${g.id}`}
                              onClick={(e) => {
                                e.preventDefault();
                                void navigator.clipboard.writeText(g.pgn);
                                setCopiedId(g.id);
                                window.setTimeout(
                                  () => setCopiedId((cur) => (cur === g.id ? null : cur)),
                                  1500
                                );
                              }}
                            >
                              {copiedId === g.id ? "Copied" : "Copy PGN"}
                            </a>
                            <a
                              href={`/api/games/${g.id}/pgn`}
                              download={`game-${g.id}.pgn`}
                            >
                              Download
                            </a>
                            <a
                              href={`#delete-${g.id}`}
                              onClick={(e) => {
                                e.preventDefault();
                                void handleDeleteGame(g.id);
                              }}
                            >
                              Delete
                            </a>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}

            {rightTab === "import" && (
              <div className="flex-1 min-h-0 flex flex-col gap-2 text-[12px]">
                <textarea
                  value={importText}
                  onChange={(e) => setImportText(e.target.value)}
                  placeholder="Paste PGN (with or without headers) or a single-line FEN..."
                  className="win-sunken p-1.5 font-mono text-[12px] outline-none w-full flex-1 min-h-0 resize-none"
                />
                {error && (
                  <div className="text-[var(--error-fg)] text-[12px] shrink-0">
                    error: {error}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <Button
                    onClick={() => void handleImport()}
                    disabled={busy || !importText.trim()}
                  >
                    Load PGN / FEN
                  </Button>
                  <Button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={busy}
                  >
                    Upload .pgn File
                  </Button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".pgn,.txt"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      void file.text().then((content) => {
                        setImportText(content);
                        void handleImport(content);
                      });
                    }}
                  />
                  {importText && (
                    <Button onClick={() => setImportText("")}>Clear</Button>
                  )}
                </div>
                <div className="text-[11px] text-black shrink-0">
                  Auto-detects PGN or FEN (imported games are unrated / practice)
                </div>
              </div>
            )}
          </Window>
        </div>
      </div>

      <div className="w-full max-w-[1340px]">
        <StatusBar
          listening={false}
          lastTranscript=""
          lastMoveSpoken={lastMoveSpoken}
          assistCount={game?.assist_total ?? 0}
        />
      </div>

      {/* Chess.com-style Win95 Stockfish Scorecard Popup */}
      {scorecardOpen && game && review && review.scorecard && (
        <ScorecardModal
          game={game}
          review={review}
          playerRating={profile?.rating ?? 1200}
          onStartQuiz={() => {
            setScorecardOpen(false);
            setReviewSubMode("quiz");
            setReviewPly(null);
            if (activeMistakeIdx === null && review.mistakes.length > 0) {
              setActiveMistakeIdx(0);
            }
          }}
          onStartWalkthrough={() => {
            setScorecardOpen(false);
            setReviewSubMode("walkthrough");
            setReviewPly(0);
          }}
          onClose={() => setScorecardOpen(false)}
        />
      )}
    </div>
  );
}
