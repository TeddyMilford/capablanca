export type Color = "white" | "black";
export type ColorChoice = Color | "random";

export interface PlayerProfile {
  rating: number;
  peak_rating: number;
  games_rated: number;
  wins: number;
  losses: number;
  draws: number;
  elo_bump: number;
  next_opponent_elo: number;
}

export interface MaterialSummary {
  captured_by_white: string[];
  captured_by_black: string[];
  diff: number;
}

export interface PositionSnapshot {
  fen: string;
  turn: Color;
  fullmove_number: number;
  in_check: boolean;
  moves: string[];
  last_move: [string, string] | null;
}

export interface GameState {
  id: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  name: string;
  player_color: Color;
  target_elo: number;
  opponent_name: string;
  sighted: boolean;
  starting_fen: string;
  fen: string;
  turn: Color;
  fullmove_number: number;
  in_check: boolean;
  is_over: boolean;
  can_claim_draw: boolean;
  result: string;
  termination: string;
  moves: string[];
  last_move: [string, string] | null;
  ply_fens: string[];
  ply_last_moves: ([string, string] | null)[];
  legal_dests: Record<string, string[]>;
  promotion_dests: string[];
  material: MaterialSummary;
  assists: Record<string, number>;
  assist_total: number;
  first_peek_move: number | null;
  rated: boolean;
  rating_before: number | null;
  rating_after: number | null;
  rating_delta: number | null;
  time_control_seconds: number;
  increment_seconds: number;
  white_time_ms: number | null;
  black_time_ms: number | null;
  can_abort: boolean;
  pgn: string;
  player_move_san?: string | null;
  opponent_move_san?: string | null;
  before_reply?: PositionSnapshot | null;
}

export interface SavedGameSummary {
  id: string;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
  name: string;
  player_color: Color;
  target_elo: number;
  opponent_name: string;
  result: string;
  termination: string;
  pgn: string;
  assists: Record<string, number>;
  assist_total: number;
  plies: number;
  is_over: boolean;
  first_peek_move: number | null;
  sighted: boolean;
  rated: boolean;
  rating_before: number | null;
  rating_after: number | null;
  rating_delta: number | null;
  time_control_seconds: number;
  increment_seconds: number;
}

export interface ReviewMistake {
  id: number;
  ply: number;
  move_number: number;
  fen: string;
  last_move: [string, string] | null;
  in_check: boolean;
  legal_dests: Record<string, string[]>;
  promotion_dests: string[];
  played_uci: string;
  played_san: string;
  severity: "blunder" | "mistake";
  cp_loss: number;
  eval_before: string;
  eval_after: string;
  hint: string;
  status: "pending" | "solved" | "revealed";
  attempts: number;
  best_uci?: string;
  best_san?: string;
  best_line_san?: string[];
}

export interface PositionEval {
  cp_white: number;
  eval_text: string;
  white_pct: number;
}

export type MoveQuality =
  | "best"
  | "excellent"
  | "good"
  | "inaccuracy"
  | "mistake"
  | "blunder";

export interface SideScorecard {
  accuracy: number;
  counts: Record<MoveQuality, number>;
}

export interface ReviewScorecard {
  white: SideScorecard;
  black: SideScorecard;
  ply_classifications: MoveQuality[];
}

export interface GameReview {
  engine: string;
  plies_analyzed: number;
  blunders: number;
  mistakes_count: number;
  solved: number;
  revealed: number;
  total: number;
  ply_evals?: PositionEval[];
  scorecard?: ReviewScorecard | null;
  mistakes: ReviewMistake[];
}

export interface RetryResult {
  correct: boolean;
  same_as_played: boolean;
  move_uci: string;
  move_san: string;
  eval_text?: string;
  message: string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export function getProfile(): Promise<PlayerProfile> {
  return request<PlayerProfile>("/api/profile");
}

export function updateProfile(params: {
  rating?: number;
  elo_bump?: number;
}): Promise<PlayerProfile> {
  return request<PlayerProfile>("/api/profile", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export function createGame(params: {
  player_color: ColorChoice;
  target_elo?: number;
  sighted: boolean;
  starting_fen?: string;
  rated?: boolean;
  time_control_seconds?: number;
  increment_seconds?: number;
}): Promise<GameState> {
  return request<GameState>("/api/games", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export function importPgn(params: {
  pgn: string;
  player_color: ColorChoice;
  target_elo?: number;
  sighted: boolean;
  name?: string;
  rated?: boolean;
}): Promise<GameState> {
  return request<GameState>("/api/games/import-pgn", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export function playMove(
  gameId: string,
  move: string,
  opts?: { elapsed_ms?: number; opponent_delay_ms?: number; bot_resign_pct?: number }
): Promise<GameState> {
  return request<GameState>(`/api/games/${gameId}/move`, {
    method: "POST",
    body: JSON.stringify({
      move,
      ...(opts?.elapsed_ms !== undefined ? { elapsed_ms: opts.elapsed_ms } : {}),
      ...(opts?.opponent_delay_ms !== undefined
        ? { opponent_delay_ms: opts.opponent_delay_ms }
        : {}),
      ...(opts?.bot_resign_pct !== undefined ? { bot_resign_pct: opts.bot_resign_pct } : {}),
    }),
  });
}

export interface AnalysisPosition {
  fen: string;
  san: string | null;
  last_move: [string, string] | null;
  turn: Color;
  in_check: boolean;
  is_over: boolean;
  legal_dests: Record<string, string[]>;
  promotion_dests: string[];
}

export function analysisMove(fen: string, move = ""): Promise<AnalysisPosition> {
  return request<AnalysisPosition>("/api/analysis", {
    method: "POST",
    body: JSON.stringify({ fen, move }),
  });
}

export function peekBoard(gameId: string): Promise<GameState> {
  return request<GameState>(`/api/games/${gameId}/peek`, {
    method: "POST",
  });
}

export function undoMove(gameId: string): Promise<GameState> {
  return request<GameState>(`/api/games/${gameId}/undo`, {
    method: "POST",
  });
}

export function resignGame(gameId: string): Promise<GameState> {
  return request<GameState>(`/api/games/${gameId}/resign`, {
    method: "POST",
  });
}

export function abortGame(gameId: string): Promise<GameState> {
  return request<GameState>(`/api/games/${gameId}/abort`, {
    method: "POST",
  });
}

export function flagGame(gameId: string, color: Color): Promise<GameState> {
  return request<GameState>(`/api/games/${gameId}/flag`, {
    method: "POST",
    body: JSON.stringify({ color }),
  });
}

export function claimDraw(gameId: string): Promise<GameState> {
  return request<GameState>(`/api/games/${gameId}/draw`, {
    method: "POST",
  });
}

export function getGame(gameId: string): Promise<GameState> {
  return request<GameState>(`/api/games/${gameId}`);
}

export async function listGames(): Promise<SavedGameSummary[]> {
  const data = await request<{ games: SavedGameSummary[] }>("/api/games");
  return data.games;
}

export function saveGame(gameId: string, name?: string): Promise<GameState> {
  return request<GameState>(`/api/games/${gameId}/save`, {
    method: "POST",
    body: JSON.stringify(name !== undefined ? { name } : {}),
  });
}

export function deleteGame(gameId: string): Promise<{ deleted: boolean; id: string }> {
  return request<{ deleted: boolean; id: string }>(`/api/games/${gameId}`, {
    method: "DELETE",
  });
}

export async function getGameReview(gameId: string): Promise<GameReview | null> {
  const data = await request<{ review: GameReview | null }>(`/api/games/${gameId}/review`);
  return data.review;
}

export function getGameEval(gameId: string, ply?: number): Promise<PositionEval> {
  const qs = ply !== undefined ? `?ply=${ply}` : "";
  return request<PositionEval>(`/api/games/${gameId}/eval${qs}`);
}

export async function runGameReview(
  gameId: string,
  force = false
): Promise<GameReview> {
  const data = await request<{ review: GameReview }>(`/api/games/${gameId}/review`, {
    method: "POST",
    body: JSON.stringify({ force }),
  });
  return data.review;
}

export function tryReviewMove(
  gameId: string,
  mistakeId: number,
  move: string
): Promise<{ result: RetryResult; review: GameReview }> {
  return request<{ result: RetryResult; review: GameReview }>(
    `/api/games/${gameId}/review/${mistakeId}/try`,
    {
      method: "POST",
      body: JSON.stringify({ move }),
    }
  );
}

export async function revealReviewMove(
  gameId: string,
  mistakeId: number
): Promise<GameReview> {
  const data = await request<{ review: GameReview }>(
    `/api/games/${gameId}/review/${mistakeId}/reveal`,
    {
      method: "POST",
    }
  );
  return data.review;
}
