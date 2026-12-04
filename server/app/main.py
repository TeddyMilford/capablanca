from __future__ import annotations

import io
import random
from typing import Literal
import chess
import chess.pgn
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from app.db import Database
from app.game import GameSession, legal_dests, parse_move, promotion_dests
from app.opponent import Maia3Opponent, Opponent
from app.review import analyze_game, eval_fen_white, evaluate_retry, find_stockfish


class NewGameRequest(BaseModel):
    player_color: Literal["white", "black", "random"] = "white"
    target_elo: int | None = Field(default=None, ge=600, le=2600)
    sighted: bool = False
    starting_fen: str = ""
    rated: bool = True
    time_control_seconds: int = Field(default=0, ge=0, le=10800)
    increment_seconds: int = Field(default=0, ge=0, le=180)


class ImportPgnRequest(BaseModel):
    pgn: str
    player_color: Literal["white", "black", "random"] = "white"
    target_elo: int | None = Field(default=None, ge=600, le=2600)
    sighted: bool = False
    name: str = ""
    rated: bool = False


class ProfileUpdateRequest(BaseModel):
    rating: int | None = Field(default=None, ge=600, le=2600)
    elo_bump: int | None = Field(default=None, ge=-400, le=400)


class MoveRequest(BaseModel):
    move: str
    elapsed_ms: int | None = Field(default=None, ge=0)
    opponent_delay_ms: int | None = Field(default=None, ge=0)
    # Bot resigns when the player's win chance is at least this percent (0 = never).
    bot_resign_pct: int = Field(default=0, ge=0, le=99)


class FlagRequest(BaseModel):
    color: Literal["white", "black"]


class SaveGameRequest(BaseModel):
    name: str | None = None


class AnalysisRequest(BaseModel):
    fen: str
    move: str = ""


class ReviewRequest(BaseModel):
    force: bool = False


def _sanitize_review(review: dict) -> dict:
    """Hide engine answers for pending mistakes so the quiz stays self-guided."""
    mistakes = []
    solved = 0
    revealed = 0
    for m in review.get("mistakes", []):
        status = m.get("status", "pending")
        if status == "solved":
            solved += 1
        elif status == "revealed":
            revealed += 1
        entry = {
            "id": m["id"],
            "ply": m["ply"],
            "move_number": m["move_number"],
            "fen": m["fen"],
            "last_move": m.get("last_move"),
            "in_check": m.get("in_check", False),
            "legal_dests": m.get("legal_dests", {}),
            "promotion_dests": m.get("promotion_dests", []),
            "played_uci": m["played_uci"],
            "played_san": m["played_san"],
            "severity": m["severity"],
            "cp_loss": m["cp_loss"],
            "eval_before": m["eval_before"],
            "eval_after": m["eval_after"],
            "hint": m["hint"],
            "status": status,
            "attempts": m.get("attempts", 0),
        }
        if status in ("solved", "revealed"):
            entry["best_uci"] = m["best_uci"]
            entry["best_san"] = m["best_san"]
            entry["best_line_san"] = m.get("best_line_san", [])
        mistakes.append(entry)
    return {
        "engine": review.get("engine", "stockfish"),
        "plies_analyzed": review.get("plies_analyzed", 0),
        "blunders": review.get("blunders", 0),
        "mistakes_count": review.get("mistakes_count", 0),
        "solved": solved,
        "revealed": revealed,
        "total": len(mistakes),
        "ply_evals": review.get("ply_evals", []),
        "scorecard": review.get("scorecard"),
        "mistakes": mistakes,
    }


def create_app(
    *,
    db: Database | None = None,
    opponent: Opponent | None = None,
) -> FastAPI:
    app = FastAPI(title="Capablanca")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    database = db or Database()
    engine = opponent or Maia3Opponent()
    sessions: dict[str, GameSession] = {}

    def persist(session: GameSession) -> None:
        if (
            session.rated
            and session.is_over
            and session.rating_after is None
            and session.player_score is not None
            and len(session.moves_uci) >= 2
        ):
            before, after, delta = database.apply_rated_result(
                opponent_elo=session.target_elo,
                score=session.player_score,
            )
            session.rating_before = before
            session.rating_after = after
            session.rating_delta = delta

        database.save_game(
            game_id=session.id,
            created_at=session.created_at,
            updated_at=session.updated_at,
            finished_at=session.finished_at,
            name=session.name,
            player_color=session.player_color,
            target_elo=session.target_elo,
            opponent_name=session.opponent_name,
            result=session.result,
            termination=session.termination,
            pgn=session.to_pgn(),
            starting_fen=session.starting_fen,
            moves_uci=session.moves_uci,
            assists=session.assists,
            first_peek_move=session.first_peek_move,
            sighted=session.sighted,
            rated=session.rated,
            rating_before=session.rating_before,
            rating_after=session.rating_after,
            rating_delta=session.rating_delta,
            time_control_seconds=session.time_control_seconds,
            increment_seconds=session.increment_seconds,
            white_time_ms=session.white_time_ms,
            black_time_ms=session.black_time_ms,
        )

    def get_session(game_id: str) -> GameSession:
        session = sessions.get(game_id)
        if session is not None:
            return session
        record = database.get_game(game_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Game not found.")
        session = GameSession.from_record(record)
        sessions[game_id] = session
        return session

    @app.get("/api/health")
    def health() -> dict:
        return {
            "status": "ok",
            "opponent": engine.name,
            "stockfish_available": find_stockfish() is not None,
        }

    @app.post("/api/analysis")
    def analysis_move(req: AnalysisRequest) -> dict:
        """Stateless free-play board: legal moves for a FEN, optionally after one move."""
        try:
            board = chess.Board(req.fen)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid FEN: {exc}") from exc
        san: str | None = None
        last_move: list[str] | None = None
        if req.move.strip():
            try:
                move = parse_move(board, req.move)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            san = board.san(move)
            board.push(move)
            last_move = [chess.square_name(move.from_square), chess.square_name(move.to_square)]
        return {
            "fen": board.fen(),
            "san": san,
            "last_move": last_move,
            "turn": "white" if board.turn == chess.WHITE else "black",
            "in_check": board.is_check(),
            "is_over": board.is_game_over(),
            "legal_dests": legal_dests(board),
            "promotion_dests": promotion_dests(board),
        }

    @app.get("/api/profile")
    def get_profile() -> dict:
        return database.get_profile()

    @app.post("/api/profile")
    def update_profile(req: ProfileUpdateRequest) -> dict:
        return database.update_profile(rating=req.rating, elo_bump=req.elo_bump)

    @app.get("/api/games")
    def list_games() -> dict:
        return {"games": database.list_games()}

    @app.get("/api/games/export.pgn")
    def export_all_pgn() -> PlainTextResponse:
        games = database.list_games(limit=500)
        body = "\n\n".join(g["pgn"].strip() for g in games if g.get("pgn"))
        if body:
            body += "\n"
        return PlainTextResponse(
            content=body,
            media_type="application/x-chess-pgn",
            headers={
                "Content-Disposition": 'attachment; filename="capablanca-games.pgn"'
            },
        )

    @app.post("/api/games/import-pgn")
    def import_pgn(req: ImportPgnRequest) -> dict:
        raw = req.pgn.strip()
        if not raw:
            raise HTTPException(status_code=400, detail="PGN is empty.")

        parsed = chess.pgn.read_game(io.StringIO(raw))
        if parsed is None:
            raise HTTPException(status_code=400, detail="Could not parse PGN.")
        if parsed.errors:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid PGN: {parsed.errors[0]}",
            )

        starting_fen = parsed.headers.get("FEN", "").strip()
        if starting_fen:
            try:
                board = chess.Board(starting_fen)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=f"Invalid FEN in PGN: {exc}") from exc
        else:
            board = chess.Board()

        color = (
            random.choice(["white", "black"])
            if req.player_color == "random"
            else req.player_color
        )

        # Derive a helpful label from PGN headers if none was supplied
        label = req.name.strip()[:80]
        if not label:
            white = parsed.headers.get("White", "").strip()
            black = parsed.headers.get("Black", "").strip()
            if white and black and white != "?" and black != "?":
                label = f"{white} vs {black}"[:80]
            else:
                event = parsed.headers.get("Event", "").strip()
                if event and event != "?":
                    label = event[:80]

        target_elo = (
            req.target_elo
            if req.target_elo is not None
            else int(database.get_profile()["next_opponent_elo"])
        )
        session = GameSession(
            name=label,
            player_color=color,
            target_elo=target_elo,
            opponent_name=engine.name,
            sighted=req.sighted,
            starting_fen=starting_fen,
            board=board,
            rated=req.rated,
        )

        for move in parsed.mainline_moves():
            if move not in session.board.legal_moves:
                raise HTTPException(
                    status_code=400,
                    detail=f"Illegal move in PGN: {move.uci()}",
                )
            session.push_move(move)

        sessions[session.id] = session

        opponent_move_san: str | None = None
        before_reply: dict | None = None
        if not session.is_over and session.board.turn != session.player_chess_color:
            before_reply = session.position_snapshot()
            reply = engine.choose_move(
                session.board,
                session.target_elo,
                opponent_elo=int(database.get_profile()["rating"]),
            )
            opponent_move_san = session.push_move(reply)

        persist(session)
        return session.to_dict(
            opponent_move_san=opponent_move_san,
            before_reply=before_reply,
        )

    @app.post("/api/games")
    def create_game(req: NewGameRequest) -> dict:
        color = (
            random.choice(["white", "black"])
            if req.player_color == "random"
            else req.player_color
        )
        fen = req.starting_fen.strip()
        if fen:
            try:
                board = chess.Board(fen)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=f"Invalid FEN: {exc}") from exc
            if not board.is_valid():
                raise HTTPException(status_code=400, detail="Invalid chess position in FEN.")
            if board.is_game_over():
                raise HTTPException(status_code=400, detail="FEN position is already game over.")
        else:
            board = chess.Board()

        target_elo = (
            req.target_elo
            if req.target_elo is not None
            else int(database.get_profile()["next_opponent_elo"])
        )
        session = GameSession(
            player_color=color,
            target_elo=target_elo,
            opponent_name=engine.name,
            sighted=req.sighted,
            starting_fen=fen,
            board=board,
            rated=req.rated and not bool(fen),
            time_control_seconds=req.time_control_seconds,
            increment_seconds=req.increment_seconds,
        )
        sessions[session.id] = session

        opponent_move_san: str | None = None
        before_reply: dict | None = None
        if not session.is_over and session.board.turn != session.player_chess_color:
            before_reply = session.position_snapshot()
            reply = engine.choose_move(
                session.board,
                session.target_elo,
                opponent_elo=int(database.get_profile()["rating"]),
            )
            opponent_move_san = session.push_move(reply)

        persist(session)
        return session.to_dict(
            opponent_move_san=opponent_move_san,
            before_reply=before_reply,
        )

    @app.get("/api/games/{game_id}")
    def get_game(game_id: str) -> dict:
        return get_session(game_id).to_dict()

    @app.get("/api/games/{game_id}/pgn")
    def get_game_pgn(game_id: str) -> PlainTextResponse:
        session = get_session(game_id)
        return PlainTextResponse(
            content=session.to_pgn() + "\n",
            media_type="application/x-chess-pgn",
            headers={
                "Content-Disposition": f'attachment; filename="game-{session.id}.pgn"'
            },
        )

    @app.post("/api/games/{game_id}/save")
    def save_game_endpoint(game_id: str, req: SaveGameRequest | None = None) -> dict:
        session = get_session(game_id)
        if req is not None and req.name is not None:
            session.name = req.name.strip()[:80]
        session.touch()
        persist(session)
        return session.to_dict()

    @app.delete("/api/games/{game_id}")
    def delete_game_endpoint(game_id: str) -> dict:
        sessions.pop(game_id, None)
        deleted = database.delete_game(game_id)
        if not deleted:
            raise HTTPException(status_code=404, detail="Game not found.")
        return {"deleted": True, "id": game_id}

    @app.post("/api/games/{game_id}/move")
    def play_move(game_id: str, req: MoveRequest) -> dict:
        session = get_session(game_id)
        if session.is_over:
            raise HTTPException(status_code=400, detail="Game is already over.")
        if session.board.turn != session.player_chess_color:
            raise HTTPException(status_code=400, detail="Not player's turn.")

        try:
            move = parse_move(session.board, req.move)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        if req.elapsed_ms is not None and session.time_control_seconds > 0:
            # Clock only starts deducting after first move has been played
            if len(session.board.move_stack) >= 1:
                session.apply_clock_spend(session.player_color, req.elapsed_ms)
                if session.is_over:
                    persist(session)
                    return session.to_dict()

        player_move_san = session.push_move(move)
        opponent_move_san: str | None = None
        before_reply: dict | None = None

        if not session.is_over and req.bot_resign_pct > 0 and find_stockfish():
            white_pct = eval_fen_white(session.board.fen())["white_pct"]
            player_pct = white_pct if session.player_color == "white" else 100 - white_pct
            if player_pct >= req.bot_resign_pct:
                session.opponent_resign()
                persist(session)
                return session.to_dict(player_move_san=player_move_san)

        if not session.is_over:
            before_reply = session.position_snapshot()
            reply = engine.choose_move(
                session.board,
                session.target_elo,
                opponent_elo=int(database.get_profile()["rating"]),
            )
            opp_color = "black" if session.player_color == "white" else "white"
            if session.time_control_seconds > 0 and len(session.board.move_stack) >= 1:
                opp_spent = min(
                    5000,
                    req.opponent_delay_ms if req.opponent_delay_ms is not None else 800,
                )
                session.apply_clock_spend(opp_color, opp_spent)
            if not session.is_over:
                opponent_move_san = session.push_move(reply)

        persist(session)
        return session.to_dict(
            player_move_san=player_move_san,
            opponent_move_san=opponent_move_san,
            before_reply=before_reply,
        )

    @app.post("/api/games/{game_id}/peek")
    def peek_board(game_id: str) -> dict:
        session = get_session(game_id)
        if not session.is_over and not session.sighted:
            session.record_assist("peek")
            persist(session)
        return session.to_dict()

    @app.post("/api/games/{game_id}/undo")
    def undo_move(game_id: str) -> dict:
        session = get_session(game_id)
        if not session.undo_to_player_turn():
            raise HTTPException(status_code=400, detail="Nothing to undo.")
        persist(session)
        return session.to_dict()

    @app.post("/api/games/{game_id}/resign")
    def resign_game(game_id: str) -> dict:
        session = get_session(game_id)
        session.resign()
        persist(session)
        return session.to_dict()

    @app.post("/api/games/{game_id}/abort")
    def abort_game(game_id: str) -> dict:
        session = get_session(game_id)
        if not session.abort():
            raise HTTPException(
                status_code=400,
                detail="Game can only be aborted before both sides have moved.",
            )
        persist(session)
        return session.to_dict()

    @app.post("/api/games/{game_id}/flag")
    def flag_game(game_id: str, req: FlagRequest) -> dict:
        session = get_session(game_id)
        if not session.flag(req.color):
            raise HTTPException(
                status_code=400,
                detail="Cannot flag this game.",
            )
        persist(session)
        return session.to_dict()

    @app.post("/api/games/{game_id}/draw")
    def claim_draw(game_id: str) -> dict:
        session = get_session(game_id)
        if not session.claim_draw():
            raise HTTPException(
                status_code=400,
                detail="Draw cannot be claimed in this position.",
            )
        persist(session)
        return session.to_dict()

    @app.get("/api/games/{game_id}/eval")
    def get_game_eval(game_id: str, ply: int | None = None) -> dict:
        session = get_session(game_id)
        ply_fens, _ = session.ply_positions()
        idx = len(ply_fens) - 1 if ply is None else max(0, min(ply, len(ply_fens) - 1))

        # Use cached review ply_evals if available for instant scrubbing
        cached = database.get_review(game_id)
        if (
            cached
            and cached.get("plies_analyzed") == len(session.moves_uci)
            and idx < len(cached.get("ply_evals", []))
        ):
            return cached["ply_evals"][idx]

        try:
            return eval_fen_white(ply_fens[idx])
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

    @app.get("/api/games/{game_id}/review")
    def get_game_review(game_id: str) -> dict:
        session = get_session(game_id)
        cached = database.get_review(game_id)
        if cached and cached.get("plies_analyzed") == len(session.moves_uci):
            return {"review": _sanitize_review(cached)}
        return {"review": None}

    @app.post("/api/games/{game_id}/review")
    def run_game_review(game_id: str, req: ReviewRequest | None = None) -> dict:
        session = get_session(game_id)
        force = bool(req.force) if req is not None else False
        cached = database.get_review(game_id)
        if (
            not force
            and cached
            and cached.get("plies_analyzed") == len(session.moves_uci)
            and cached.get("scorecard") is not None
        ):
            return {"review": _sanitize_review(cached)}

        try:
            review = analyze_game(
                starting_fen=session.starting_fen,
                moves_uci=session.moves_uci,
                player_color=session.player_color,
            )
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail=str(exc)) from exc

        database.save_review(game_id, review)
        return {"review": _sanitize_review(review)}

    @app.post("/api/games/{game_id}/review/{mistake_id}/try")
    def try_review_move(game_id: str, mistake_id: int, req: MoveRequest) -> dict:
        session = get_session(game_id)
        review = database.get_review(game_id)
        if not review or review.get("plies_analyzed") != len(session.moves_uci):
            raise HTTPException(status_code=404, detail="Run Stockfish review first.")
        mistakes = review.get("mistakes", [])
        if mistake_id < 0 or mistake_id >= len(mistakes):
            raise HTTPException(status_code=404, detail="Mistake not found.")

        mistake = mistakes[mistake_id]
        try:
            result = evaluate_retry(
                mistake=mistake,
                candidate_raw=req.move,
                player_color=session.player_color,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        mistake["attempts"] = int(mistake.get("attempts", 0)) + 1
        if result["correct"] and mistake.get("status") == "pending":
            mistake["status"] = "solved"
        database.save_review(game_id, review)
        return {"result": result, "review": _sanitize_review(review)}

    @app.post("/api/games/{game_id}/review/{mistake_id}/reveal")
    def reveal_review_move(game_id: str, mistake_id: int) -> dict:
        session = get_session(game_id)
        review = database.get_review(game_id)
        if not review or review.get("plies_analyzed") != len(session.moves_uci):
            raise HTTPException(status_code=404, detail="Run Stockfish review first.")
        mistakes = review.get("mistakes", [])
        if mistake_id < 0 or mistake_id >= len(mistakes):
            raise HTTPException(status_code=404, detail="Mistake not found.")

        if mistakes[mistake_id].get("status") == "pending":
            mistakes[mistake_id]["status"] = "revealed"
        database.save_review(game_id, review)
        return {"review": _sanitize_review(review)}

    return app


app = create_app()
