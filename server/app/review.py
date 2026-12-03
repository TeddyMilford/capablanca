from __future__ import annotations

import math
import os
import shutil
from pathlib import Path
from typing import Any

import chess
import chess.engine

from app.game import legal_dests, parse_move, promotion_dests

PIECE_NAMES = {
    chess.PAWN: "pawn",
    chess.KNIGHT: "knight",
    chess.BISHOP: "bishop",
    chess.ROOK: "rook",
    chess.QUEEN: "queen",
    chess.KING: "king",
}


def find_stockfish() -> str | None:
    env_path = os.environ.get("STOCKFISH_PATH", "").strip()
    if env_path and Path(env_path).is_file():
        return env_path
    found = shutil.which("stockfish")
    if found:
        return found
    for candidate in ("/opt/homebrew/bin/stockfish", "/usr/local/bin/stockfish"):
        if Path(candidate).is_file():
            return candidate
    return None


def _score_cp(pov: chess.engine.PovScore, color: chess.Color) -> int:
    rel = pov.pov(color)
    mate = rel.mate()
    if mate is not None:
        if mate > 0:
            return max(9000, 10000 - mate * 10)
        return min(-9000, -10000 - mate * 10)
    cp = rel.score()
    return 0 if cp is None else int(cp)


def _format_eval(cp: int) -> str:
    if cp >= 9000:
        plies = max(1, (10000 - cp) // 10)
        return f"+M{plies}"
    if cp <= -9000:
        plies = max(1, (10000 + cp) // 10)
        return f"-M{plies}"
    val = cp / 100.0
    return f"{val:+.1f}"


def _win_prob(cp: int) -> float:
    clamped = max(-2000, min(2000, cp))
    return 50.0 + 50.0 * (2.0 / (1.0 + math.exp(-0.00368208 * clamped)) - 1.0)


def _move_accuracy(win_drop: float) -> float:
    acc = 103.1668 * math.exp(-0.04354 * max(0.0, win_drop)) - 3.1669
    return max(0.0, min(100.0, acc))


def _classify_move_quality(
    *,
    before_cp: int,
    after_cp: int,
    played_uci: str,
    best_uci: str | None,
) -> str:
    if best_uci and played_uci == best_uci:
        return "best"
    severe = _classify_mistake(before_cp, after_cp)
    if severe == "blunder":
        return "blunder"
    if severe == "mistake":
        return "mistake"
    cp_loss = max(0, before_cp - after_cp)
    win_drop = max(0.0, _win_prob(before_cp) - _win_prob(after_cp))
    if win_drop <= 1.0 and cp_loss <= 15:
        return "best"
    if win_drop <= 3.0 and cp_loss <= 35:
        return "excellent"
    if win_drop <= 6.5 and cp_loss <= 70:
        return "good"
    return "inaccuracy"


def eval_fen_white(
    fen: str,
    *,
    stockfish_path: str | None = None,
    depth: int = 12,
    time_limit: float = 0.08,
) -> dict[str, Any]:
    """Evaluate a single FEN from White's perspective for the advantage bar."""
    board = chess.Board(fen)
    if board.is_game_over():
        outcome = board.outcome()
        if outcome is None or outcome.winner is None:
            cp_white = 0
        elif outcome.winner == chess.WHITE:
            cp_white = 10000
        else:
            cp_white = -10000
        return {
            "cp_white": cp_white,
            "eval_text": _format_eval(cp_white),
            "white_pct": round(_win_prob(cp_white), 1),
        }

    path = stockfish_path or find_stockfish()
    if not path:
        raise RuntimeError("Stockfish binary not found.")

    engine = chess.engine.SimpleEngine.popen_uci(path)
    try:
        info = engine.analyse(board, chess.engine.Limit(depth=depth, time=time_limit))
        score = info.get("score")
        cp_white = _score_cp(score, chess.WHITE) if score is not None else 0
    finally:
        engine.quit()

    return {
        "cp_white": cp_white,
        "eval_text": _format_eval(cp_white),
        "white_pct": round(_win_prob(cp_white), 1),
    }


def _pv_to_san(board: chess.Board, pv: list[chess.Move], max_plies: int = 5) -> list[str]:
    copy = board.copy(stack=False)
    out: list[str] = []
    for move in pv[:max_plies]:
        if move not in copy.legal_moves:
            break
        out.append(copy.san(move))
        copy.push(move)
    return out


def _build_hint(board: chess.Board, best_move: chess.Move) -> str:
    piece = board.piece_at(best_move.from_square)
    sq = chess.square_name(best_move.from_square)
    if piece is None:
        return f"try moving from {sq}"
    name = PIECE_NAMES.get(piece.piece_type, "piece")
    if board.is_castling(best_move):
        return "consider castling"
    if board.is_capture(best_move):
        return f"look for a capture with your {name} on {sq}"
    return f"try moving your {name} on {sq}"


def _classify_mistake(before_cp: int, after_cp: int) -> str | None:
    cp_loss = max(0, before_cp - after_cp)
    win_drop = max(0.0, _win_prob(before_cp) - _win_prob(after_cp))
    # Don't flag minor inaccuracies in completely decided positions
    if before_cp <= -800 and after_cp <= -800:
        return None
    if before_cp >= 800 and after_cp >= 700:
        return None
    if win_drop >= 20.0 or (cp_loss >= 200 and abs(before_cp) < 700):
        return "blunder"
    if win_drop >= 10.0 or (cp_loss >= 100 and abs(before_cp) < 500):
        return "mistake"
    return None


def analyze_game(
    *,
    starting_fen: str,
    moves_uci: list[str],
    player_color: str,
    stockfish_path: str | None = None,
    scan_depth: int = 12,
    scan_time: float = 0.08,
    detail_depth: int = 14,
    detail_time: float = 0.16,
) -> dict[str, Any]:
    path = stockfish_path or find_stockfish()
    if not path:
        raise RuntimeError(
            "Stockfish binary not found. Install it (e.g. `brew install stockfish`) "
            "or set STOCKFISH_PATH."
        )

    board = chess.Board(starting_fen) if starting_fen else chess.Board()
    player_chess_color = chess.WHITE if player_color == "white" else chess.BLACK

    if not moves_uci:
        return {
            "engine": "stockfish",
            "plies_analyzed": 0,
            "blunders": 0,
            "mistakes_count": 0,
            "mistakes": [],
        }

    # Build all board snapshots & moves up front
    boards: list[chess.Board] = [board.copy(stack=False)]
    moves: list[chess.Move] = []
    move_sans: list[str] = []
    for uci in moves_uci:
        move = chess.Move.from_uci(uci)
        if move not in board.legal_moves:
            break
        move_sans.append(board.san(move))
        board.push(move)
        moves.append(move)
        boards.append(board.copy(stack=False))

    engine = chess.engine.SimpleEngine.popen_uci(path)
    try:
        try:
            engine.configure({"Threads": 2, "Hash": 64})
        except chess.engine.EngineError:
            pass

        # Pass 1: fast single-PV eval + top move at every ply from player's perspective
        evals_cp: list[int] = []
        scan_best_ucis: list[str | None] = []
        scan_limit = chess.engine.Limit(depth=scan_depth, time=scan_time)
        for snap in boards:
            if snap.is_game_over():
                outcome = snap.outcome()
                if outcome is None or outcome.winner is None:
                    evals_cp.append(0)
                elif outcome.winner == player_chess_color:
                    evals_cp.append(10000)
                else:
                    evals_cp.append(-10000)
                scan_best_ucis.append(None)
            else:
                info = engine.analyse(snap, scan_limit)
                score = info.get("score")
                pv = info.get("pv") or []
                evals_cp.append(
                    _score_cp(score, player_chess_color) if score is not None else 0
                )
                scan_best_ucis.append(pv[0].uci() if pv else None)

        # Pass 2: detailed MultiPV on each flagged player mistake
        detail_limit = chess.engine.Limit(depth=detail_depth, time=detail_time)
        mistakes: list[dict[str, Any]] = []
        for idx, move in enumerate(moves):
            before_board = boards[idx]
            if before_board.turn != player_chess_color:
                continue

            before_cp = evals_cp[idx]
            after_cp = evals_cp[idx + 1]
            severity = _classify_mistake(before_cp, after_cp)
            if severity is None:
                continue

            multipv_info = engine.analyse(before_board, detail_limit, multipv=3)
            if not isinstance(multipv_info, list):
                multipv_info = [multipv_info]

            accepted: list[dict[str, Any]] = []
            best_cp = before_cp
            best_uci = ""
            best_san = ""
            best_line_san: list[str] = []
            hint = ""

            for rank, item in enumerate(multipv_info):
                pv = item.get("pv") or []
                score = item.get("score")
                if not pv or score is None:
                    continue
                cand_move = pv[0]
                cand_cp = _score_cp(score, player_chess_color)
                cand_san = before_board.san(cand_move)
                if rank == 0:
                    best_cp = cand_cp
                    best_uci = cand_move.uci()
                    best_san = cand_san
                    best_line_san = _pv_to_san(before_board, pv, max_plies=5)
                    hint = _build_hint(before_board, cand_move)

                # Accept any top-3 alternative close to best move
                loss_vs_best = max(0, best_cp - cand_cp)
                win_vs_best = max(0.0, _win_prob(best_cp) - _win_prob(cand_cp))
                if (loss_vs_best <= 60 or win_vs_best <= 4.0) and cand_move.uci() != move.uci():
                    accepted.append(
                        {
                            "uci": cand_move.uci(),
                            "san": cand_san,
                            "cp": cand_cp,
                            "eval_text": _format_eval(cand_cp),
                        }
                    )

            # Skip if after deeper MultiPV the played move actually turned out fine
            if not best_uci or best_uci == move.uci():
                continue
            deeper_severity = _classify_mistake(best_cp, after_cp)
            if deeper_severity is None:
                continue

            prev_move = moves[idx - 1] if idx > 0 else None
            last_move = (
                [
                    chess.square_name(prev_move.from_square),
                    chess.square_name(prev_move.to_square),
                ]
                if prev_move is not None
                else None
            )

            mistakes.append(
                {
                    "id": len(mistakes),
                    "ply": idx + 1,
                    "move_number": before_board.fullmove_number,
                    "fen": before_board.fen(),
                    "last_move": last_move,
                    "in_check": before_board.is_check(),
                    "legal_dests": legal_dests(before_board),
                    "promotion_dests": promotion_dests(before_board),
                    "played_uci": move.uci(),
                    "played_san": move_sans[idx],
                    "severity": deeper_severity,
                    "cp_before": best_cp,
                    "cp_after": after_cp,
                    "cp_loss": max(0, best_cp - after_cp),
                    "eval_before": _format_eval(best_cp),
                    "eval_after": _format_eval(after_cp),
                    "best_uci": best_uci,
                    "best_san": best_san,
                    "best_line_san": best_line_san,
                    "accepted": accepted,
                    "hint": hint,
                    "status": "pending",
                    "attempts": 0,
                }
            )
    finally:
        engine.quit()

    blunders = sum(1 for m in mistakes if m["severity"] == "blunder")
    mistakes_count = sum(1 for m in mistakes if m["severity"] == "mistake")

    # Compute per-move classifications and Chess.com-style accuracy scorecard for both sides
    mistake_severity_by_ply = {m["ply"]: m["severity"] for m in mistakes}
    side_accs: dict[str, list[float]] = {"white": [], "black": []}
    side_counts: dict[str, dict[str, int]] = {
        "white": {
            "best": 0,
            "excellent": 0,
            "good": 0,
            "inaccuracy": 0,
            "mistake": 0,
            "blunder": 0,
        },
        "black": {
            "best": 0,
            "excellent": 0,
            "good": 0,
            "inaccuracy": 0,
            "mistake": 0,
            "blunder": 0,
        },
    }
    ply_classifications: list[str] = []

    for idx, move in enumerate(moves):
        before_board = boards[idx]
        mover_is_white = before_board.turn == chess.WHITE
        mover_key = "white" if mover_is_white else "black"
        # Convert evals_cp (in player_chess_color POV) into mover's POV
        mover_sign = 1 if before_board.turn == player_chess_color else -1
        m_before = evals_cp[idx] * mover_sign
        m_after = evals_cp[idx + 1] * mover_sign
        win_drop = max(0.0, _win_prob(m_before) - _win_prob(m_after))
        side_accs[mover_key].append(_move_accuracy(win_drop))

        ply_num = idx + 1
        if ply_num in mistake_severity_by_ply:
            quality = mistake_severity_by_ply[ply_num]
        else:
            quality = _classify_move_quality(
                before_cp=m_before,
                after_cp=m_after,
                played_uci=move.uci(),
                best_uci=scan_best_ucis[idx],
            )
            # Keep player's non-flagged moves from showing as mistake/blunder
            if before_board.turn == player_chess_color and quality in ("mistake", "blunder"):
                quality = "inaccuracy"

        side_counts[mover_key][quality] += 1
        ply_classifications.append(quality)

    scorecard = {
        "white": {
            "accuracy": round(
                sum(side_accs["white"]) / len(side_accs["white"]), 1
            )
            if side_accs["white"]
            else 0.0,
            "counts": side_counts["white"],
        },
        "black": {
            "accuracy": round(
                sum(side_accs["black"]) / len(side_accs["black"]), 1
            )
            if side_accs["black"]
            else 0.0,
            "counts": side_counts["black"],
        },
        "ply_classifications": ply_classifications,
    }

    # Also store per-ply evals from White's perspective for instant eval-bar scrubbing
    sign = 1 if player_chess_color == chess.WHITE else -1
    ply_evals = [
        {
            "cp_white": cp * sign,
            "eval_text": _format_eval(cp * sign),
            "white_pct": round(_win_prob(cp * sign), 1),
        }
        for cp in evals_cp
    ]
    return {
        "engine": "stockfish",
        "plies_analyzed": len(moves),
        "blunders": blunders,
        "mistakes_count": mistakes_count,
        "ply_evals": ply_evals,
        "scorecard": scorecard,
        "mistakes": mistakes,
    }


def evaluate_retry(
    *,
    mistake: dict[str, Any],
    candidate_raw: str,
    player_color: str,
    stockfish_path: str | None = None,
) -> dict[str, Any]:
    board = chess.Board(mistake["fen"])
    move = parse_move(board, candidate_raw)
    move_uci = move.uci()
    move_san = board.san(move)

    if move_uci == mistake["played_uci"]:
        return {
            "correct": False,
            "same_as_played": True,
            "move_uci": move_uci,
            "move_san": move_san,
            "message": f"{move_san} is what you played in the game — find a better move.",
        }

    accepted_ucis = {item["uci"] for item in mistake.get("accepted", [])}
    if move_uci == mistake["best_uci"] or move_uci in accepted_ucis:
        is_top = move_uci == mistake["best_uci"]
        best_san = mistake["best_san"]
        msg = (
            f"Exact best move! {move_san} ({mistake['eval_before']})."
            if is_top
            else f"Good find! {move_san} is strong (engine top: {best_san})."
        )
        return {
            "correct": True,
            "same_as_played": False,
            "move_uci": move_uci,
            "move_san": move_san,
            "message": msg,
        }

    # Check with Stockfish in case the user found another equally strong move outside top-3
    path = stockfish_path or find_stockfish()
    if path:
        player_chess_color = chess.WHITE if player_color == "white" else chess.BLACK
        after = board.copy(stack=False)
        after.push(move)
        engine = chess.engine.SimpleEngine.popen_uci(path)
        try:
            if after.is_game_over():
                outcome = after.outcome()
                if outcome is None or outcome.winner is None:
                    cand_cp = 0
                elif outcome.winner == player_chess_color:
                    cand_cp = 10000
                else:
                    cand_cp = -10000
            else:
                info = engine.analyse(after, chess.engine.Limit(depth=12, time=0.10))
                score = info.get("score")
                cand_cp = (
                    _score_cp(score, player_chess_color) if score is not None else 0
                )
        finally:
            engine.quit()

        best_cp = int(mistake["cp_before"])
        loss = max(0, best_cp - cand_cp)
        win_drop = max(0.0, _win_prob(best_cp) - _win_prob(cand_cp))
        if loss <= 60 or win_drop <= 4.0:
            return {
                "correct": True,
                "same_as_played": False,
                "move_uci": move_uci,
                "move_san": move_san,
                "message": f"Good find! {move_san} ({_format_eval(cand_cp)}) holds the position.",
            }
        return {
            "correct": False,
            "same_as_played": False,
            "move_uci": move_uci,
            "move_san": move_san,
            "eval_text": _format_eval(cand_cp),
            "message": f"{move_san} ({_format_eval(cand_cp)}) still gives up ~{loss / 100:.1f} pawns. Try again.",
        }

    return {
        "correct": False,
        "same_as_played": False,
        "move_uci": move_uci,
        "move_san": move_san,
        "message": f"{move_san} isn't the best move here. Try again.",
    }
