from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
import uuid
import chess
import chess.pgn


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def parse_move(board: chess.Board, text: str) -> chess.Move:
    """Parse a player's typed move as SAN or UCI using python-chess."""
    raw = text.strip()
    if not raw:
        raise ValueError("Empty move.")

    # Normalize zero-castling notation to standard SAN O-O / O-O-O.
    normalized = raw
    if normalized in ("0-0", "o-o"):
        normalized = "O-O"
    elif normalized in ("0-0-0", "o-o-o"):
        normalized = "O-O-O"

    # 1. Standard SAN (e.g. e4, Nf3, exd5, O-O, e8=Q)
    try:
        return board.parse_san(normalized)
    except ValueError:
        pass

    # 2. UCI (e.g. e2e4, g1f3, e7e8q)
    try:
        move = chess.Move.from_uci(raw.lower())
        if move in board.legal_moves:
            return move
    except ValueError:
        pass

    # 3. Case-insensitive SAN fallback (e.g. "nf3" -> "Nf3") if unique
    lowered = normalized.lower()
    matches = [
        move
        for move in board.legal_moves
        if board.san(move).rstrip("+#").lower() == lowered.rstrip("+#")
    ]
    if len(matches) == 1:
        return matches[0]

    raise ValueError(f"Illegal or unrecognized move: {text!r}")


def legal_dests(board: chess.Board) -> dict[str, list[str]]:
    """Return chessground-compatible legal destination map: {from_sq: [to_sq, ...]}."""
    dests: dict[str, list[str]] = {}
    for move in board.legal_moves:
        src = chess.square_name(move.from_square)
        dst = chess.square_name(move.to_square)
        dests.setdefault(src, [])
        if dst not in dests[src]:
            dests[src].append(dst)
    return dests


def promotion_dests(board: chess.Board) -> list[str]:
    """Return unique 'from+to' UCI prefixes (e.g. 'e7e8') for legal promotion moves."""
    seen: set[str] = set()
    for move in board.legal_moves:
        if move.promotion is not None:
            seen.add(chess.square_name(move.from_square) + chess.square_name(move.to_square))
    return sorted(seen)


_START_COUNTS = {
    chess.QUEEN: 1,
    chess.ROOK: 2,
    chess.BISHOP: 2,
    chess.KNIGHT: 2,
    chess.PAWN: 8,
}
_PIECE_VALUES = {
    chess.QUEEN: 9,
    chess.ROOK: 5,
    chess.BISHOP: 3,
    chess.KNIGHT: 3,
    chess.PAWN: 1,
}
_PIECE_LETTERS = {
    chess.QUEEN: "Q",
    chess.ROOK: "R",
    chess.BISHOP: "B",
    chess.KNIGHT: "N",
    chess.PAWN: "P",
}


def material_summary(board: chess.Board) -> dict:
    """Return captured piece letters and material balance (positive = White ahead)."""
    white_score = 0
    black_score = 0
    captured_by_white: list[str] = []
    captured_by_black: list[str] = []

    for piece_type, start_n in _START_COUNTS.items():
        w_n = len(board.pieces(piece_type, chess.WHITE))
        b_n = len(board.pieces(piece_type, chess.BLACK))
        white_score += w_n * _PIECE_VALUES[piece_type]
        black_score += b_n * _PIECE_VALUES[piece_type]
        if b_n < start_n:
            captured_by_white.extend([_PIECE_LETTERS[piece_type]] * (start_n - b_n))
        if w_n < start_n:
            captured_by_black.extend([_PIECE_LETTERS[piece_type]] * (start_n - w_n))

    return {
        "captured_by_white": captured_by_white,
        "captured_by_black": captured_by_black,
        "diff": white_score - black_score,
    }


@dataclass
class GameSession:
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    created_at: str = field(default_factory=_now_iso)
    updated_at: str = field(default_factory=_now_iso)
    finished_at: str | None = None
    name: str = ""
    player_color: str = "white"
    target_elo: int = 1500
    opponent_name: str = "maia3-5m"
    sighted: bool = False
    starting_fen: str = ""
    board: chess.Board = field(default_factory=chess.Board)
    san_history: list[str] = field(default_factory=list)
    assists: dict[str, int] = field(default_factory=dict)
    first_peek_move: int | None = None
    resigned_by: str | None = None
    flagged_by: str | None = None
    aborted: bool = False
    draw_claimed: bool = False
    rated: bool = True
    rating_before: int | None = None
    rating_after: int | None = None
    rating_delta: int | None = None
    time_control_seconds: int = 0
    increment_seconds: int = 0
    white_time_ms: int | None = None
    black_time_ms: int | None = None

    def __post_init__(self) -> None:
        if self.time_control_seconds > 0:
            if self.white_time_ms is None:
                self.white_time_ms = self.time_control_seconds * 1000
            if self.black_time_ms is None:
                self.black_time_ms = self.time_control_seconds * 1000

    @classmethod
    def from_record(cls, record: dict) -> GameSession:
        starting_fen = record.get("starting_fen") or ""
        board = chess.Board(starting_fen) if starting_fen else chess.Board()
        san_history: list[str] = []
        for uci in record.get("moves_uci") or []:
            move = chess.Move.from_uci(uci)
            san_history.append(board.san(move))
            board.push(move)

        resigned_by: str | None = None
        if record.get("termination") == "resign":
            resigned_by = "white" if record.get("result") == "0-1" else "black"
        flagged_by: str | None = None
        if record.get("termination") == "timeout":
            flagged_by = "white" if record.get("result") == "0-1" else "black"
        aborted = record.get("termination") == "aborted"
        draw_claimed = record.get("termination") == "draw_claimed"

        return cls(
            id=record["id"],
            created_at=record["created_at"],
            updated_at=record.get("updated_at") or record["created_at"],
            finished_at=record.get("finished_at"),
            name=record.get("name") or "",
            player_color=record["player_color"],
            target_elo=int(record["target_elo"]),
            opponent_name=record["opponent_name"],
            sighted=bool(record.get("sighted", False)),
            starting_fen=starting_fen,
            board=board,
            san_history=san_history,
            assists=dict(record.get("assists") or {}),
            first_peek_move=record.get("first_peek_move"),
            resigned_by=resigned_by,
            flagged_by=flagged_by,
            aborted=aborted,
            draw_claimed=draw_claimed,
            rated=bool(record.get("rated", True)),
            rating_before=record.get("rating_before"),
            rating_after=record.get("rating_after"),
            rating_delta=record.get("rating_delta"),
            time_control_seconds=int(record.get("time_control_seconds") or 0),
            increment_seconds=int(record.get("increment_seconds") or 0),
            white_time_ms=record.get("white_time_ms"),
            black_time_ms=record.get("black_time_ms"),
        )

    @property
    def moves_uci(self) -> list[str]:
        return [m.uci() for m in self.board.move_stack]

    def touch(self) -> None:
        self.updated_at = _now_iso()

    @property
    def player_chess_color(self) -> chess.Color:
        return chess.WHITE if self.player_color == "white" else chess.BLACK

    @property
    def is_over(self) -> bool:
        return (
            self.aborted
            or self.resigned_by is not None
            or self.flagged_by is not None
            or self.draw_claimed
            or self.board.is_game_over()
        )

    @property
    def result(self) -> str:
        if self.aborted:
            return "*"
        if self.draw_claimed:
            return "1/2-1/2"
        if self.resigned_by == "white" or self.flagged_by == "white":
            return "0-1"
        if self.resigned_by == "black" or self.flagged_by == "black":
            return "1-0"
        if self.board.is_game_over():
            return self.board.result()
        return "*"

    @property
    def player_score(self) -> float | None:
        if not self.is_over or self.aborted:
            return None
        res = self.result
        if res == "1/2-1/2":
            return 0.5
        if res == "1-0":
            return 1.0 if self.player_color == "white" else 0.0
        if res == "0-1":
            return 1.0 if self.player_color == "black" else 0.0
        return None

    @property
    def termination(self) -> str:
        if self.aborted:
            return "aborted"
        if self.draw_claimed:
            return "draw_claimed"
        if self.resigned_by is not None:
            return "resign"
        if self.flagged_by is not None:
            return "timeout"
        outcome = self.board.outcome()
        if outcome is None:
            return "in_progress"
        return outcome.termination.name.lower()

    def push_move(self, move: chess.Move) -> str:
        san = self.board.san(move)
        self.board.push(move)
        self.san_history.append(san)
        self.touch()
        if self.board.is_game_over() and self.finished_at is None:
            self.finished_at = _now_iso()
        return san

    def record_assist(self, kind: str) -> None:
        self.assists[kind] = self.assists.get(kind, 0) + 1
        if kind == "peek" and self.first_peek_move is None:
            self.first_peek_move = self.board.fullmove_number
        self.touch()

    def undo_to_player_turn(self) -> bool:
        if not self.board.move_stack or self.is_over:
            return False
        # Pop opponent's reply if it's currently player's turn, then pop player's move.
        if self.board.turn == self.player_chess_color and len(self.board.move_stack) >= 2:
            self.board.pop()
            self.san_history.pop()
            self.board.pop()
            self.san_history.pop()
            self.record_assist("undo")
            return True
        if self.board.turn != self.player_chess_color and len(self.board.move_stack) >= 1:
            self.board.pop()
            self.san_history.pop()
            self.record_assist("undo")
            return True
        return False

    def resign(self) -> None:
        if not self.is_over:
            self.resigned_by = self.player_color
            self.finished_at = _now_iso()
            self.touch()

    def opponent_resign(self) -> None:
        if not self.is_over:
            self.resigned_by = "black" if self.player_color == "white" else "white"
            self.finished_at = _now_iso()
            self.touch()

    def abort(self) -> bool:
        if self.is_over or len(self.board.move_stack) >= 2:
            return False
        self.aborted = True
        self.finished_at = _now_iso()
        self.touch()
        return True

    def flag(self, color: str) -> bool:
        if self.is_over or self.time_control_seconds <= 0:
            return False
        if color not in ("white", "black"):
            return False
        if color == "white":
            self.white_time_ms = 0
        else:
            self.black_time_ms = 0
        self.flagged_by = color
        self.finished_at = _now_iso()
        self.touch()
        return True

    def apply_clock_spend(self, color: str, elapsed_ms: int) -> None:
        if self.time_control_seconds <= 0 or self.is_over:
            return
        spent = max(0, int(elapsed_ms))
        inc_ms = max(0, self.increment_seconds) * 1000
        if color == "white":
            cur = self.white_time_ms if self.white_time_ms is not None else self.time_control_seconds * 1000
            rem = cur - spent
            if rem <= 0:
                self.white_time_ms = 0
                self.flagged_by = "white"
                self.finished_at = _now_iso()
            else:
                self.white_time_ms = rem + inc_ms
        else:
            cur = self.black_time_ms if self.black_time_ms is not None else self.time_control_seconds * 1000
            rem = cur - spent
            if rem <= 0:
                self.black_time_ms = 0
                self.flagged_by = "black"
                self.finished_at = _now_iso()
            else:
                self.black_time_ms = rem + inc_ms
        self.touch()

    def claim_draw(self) -> bool:
        if self.is_over or not self.board.can_claim_draw():
            return False
        self.draw_claimed = True
        self.finished_at = _now_iso()
        self.touch()
        return True

    def ply_positions(self) -> tuple[list[str], list[list[str] | None]]:
        replay = chess.Board(self.starting_fen) if self.starting_fen else chess.Board()
        fens = [replay.fen()]
        last_moves: list[list[str] | None] = [None]
        for move in self.board.move_stack:
            replay.push(move)
            fens.append(replay.fen())
            last_moves.append(
                [chess.square_name(move.from_square), chess.square_name(move.to_square)]
            )
        return fens, last_moves

    def to_pgn(self) -> str:
        game = chess.pgn.Game()
        game.headers["Event"] = "Capablanca"
        game.headers["Date"] = self.created_at[:10].replace("-", ".")
        if self.player_color == "white":
            game.headers["White"] = "Player"
            game.headers["Black"] = f"{self.opponent_name} ({self.target_elo})"
        else:
            game.headers["White"] = f"{self.opponent_name} ({self.target_elo})"
            game.headers["Black"] = "Player"
        game.headers["Result"] = self.result
        game.headers["Termination"] = self.termination
        game.headers["TimeControl"] = (
            f"{self.time_control_seconds}+{self.increment_seconds}"
            if self.time_control_seconds > 0
            else "-"
        )
        if self.starting_fen:
            game.setup(chess.Board(self.starting_fen))

        node: chess.pgn.GameNode = game
        for move in self.board.move_stack:
            node = node.add_variation(move)

        exporter = chess.pgn.StringExporter(headers=True, variations=False, comments=False)
        return game.accept(exporter)

    def position_snapshot(self) -> dict:
        last_move_uci: list[str] | None = None
        if self.board.move_stack:
            last = self.board.move_stack[-1]
            last_move_uci = [
                chess.square_name(last.from_square),
                chess.square_name(last.to_square),
            ]
        return {
            "fen": self.board.fen(),
            "turn": "white" if self.board.turn == chess.WHITE else "black",
            "fullmove_number": self.board.fullmove_number,
            "in_check": self.board.is_check(),
            "moves": list(self.san_history),
            "last_move": last_move_uci,
        }

    def to_dict(
        self,
        *,
        player_move_san: str | None = None,
        opponent_move_san: str | None = None,
        before_reply: dict | None = None,
    ) -> dict:
        snap = self.position_snapshot()
        ply_fens, ply_last_moves = self.ply_positions()
        return {
            "id": self.id,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "finished_at": self.finished_at,
            "name": self.name,
            "player_color": self.player_color,
            "target_elo": self.target_elo,
            "opponent_name": self.opponent_name,
            "sighted": self.sighted,
            "starting_fen": self.starting_fen,
            "fen": snap["fen"],
            "turn": snap["turn"],
            "fullmove_number": snap["fullmove_number"],
            "in_check": snap["in_check"],
            "is_over": self.is_over,
            "can_claim_draw": (not self.is_over) and self.board.can_claim_draw(),
            "result": self.result,
            "termination": self.termination,
            "moves": snap["moves"],
            "last_move": snap["last_move"],
            "ply_fens": ply_fens,
            "ply_last_moves": ply_last_moves,
            "legal_dests": {} if self.is_over else legal_dests(self.board),
            "promotion_dests": [] if self.is_over else promotion_dests(self.board),
            "material": material_summary(self.board),
            "assists": dict(self.assists),
            "assist_total": sum(self.assists.values()),
            "first_peek_move": self.first_peek_move,
            "rated": self.rated,
            "rating_before": self.rating_before,
            "rating_after": self.rating_after,
            "rating_delta": self.rating_delta,
            "time_control_seconds": self.time_control_seconds,
            "increment_seconds": self.increment_seconds,
            "white_time_ms": self.white_time_ms,
            "black_time_ms": self.black_time_ms,
            "can_abort": (not self.is_over) and len(self.board.move_stack) < 2,
            "pgn": self.to_pgn(),
            "player_move_san": player_move_san,
            "opponent_move_san": opponent_move_san,
            "before_reply": before_reply,
        }
