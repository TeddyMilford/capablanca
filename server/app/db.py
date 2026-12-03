from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

DEFAULT_DB_PATH = Path(__file__).resolve().parent.parent / "data" / "trainer.db"


class Database:
    def __init__(self, path: Path | str = DEFAULT_DB_PATH) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS games (
                    id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL DEFAULT '',
                    finished_at TEXT,
                    name TEXT NOT NULL DEFAULT '',
                    player_color TEXT NOT NULL,
                    target_elo INTEGER NOT NULL,
                    opponent_name TEXT NOT NULL,
                    result TEXT NOT NULL,
                    termination TEXT NOT NULL,
                    pgn TEXT NOT NULL,
                    starting_fen TEXT NOT NULL DEFAULT '',
                    moves_uci_json TEXT NOT NULL DEFAULT '[]',
                    assists_json TEXT NOT NULL,
                    first_peek_move INTEGER,
                    sighted INTEGER NOT NULL DEFAULT 0,
                    rated INTEGER NOT NULL DEFAULT 1,
                    rating_before INTEGER,
                    rating_after INTEGER,
                    rating_delta INTEGER,
                    review_json TEXT,
                    time_control_seconds INTEGER NOT NULL DEFAULT 0,
                    increment_seconds INTEGER NOT NULL DEFAULT 0,
                    white_time_ms INTEGER,
                    black_time_ms INTEGER
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS profile (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    rating INTEGER NOT NULL DEFAULT 1200,
                    peak_rating INTEGER NOT NULL DEFAULT 1200,
                    games_rated INTEGER NOT NULL DEFAULT 0,
                    wins INTEGER NOT NULL DEFAULT 0,
                    losses INTEGER NOT NULL DEFAULT 0,
                    draws INTEGER NOT NULL DEFAULT 0,
                    elo_bump INTEGER NOT NULL DEFAULT 25
                )
                """
            )
            conn.execute("INSERT OR IGNORE INTO profile (id) VALUES (1)")
            # Migrate existing tables created before newer columns existed.
            cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(games)").fetchall()
            }
            if "updated_at" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''")
            if "name" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN name TEXT NOT NULL DEFAULT ''")
            if "moves_uci_json" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN moves_uci_json TEXT NOT NULL DEFAULT '[]'")
            if "starting_fen" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN starting_fen TEXT NOT NULL DEFAULT ''")
            if "rated" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN rated INTEGER NOT NULL DEFAULT 1")
            if "rating_before" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN rating_before INTEGER")
            if "rating_after" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN rating_after INTEGER")
            if "rating_delta" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN rating_delta INTEGER")
            if "review_json" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN review_json TEXT")
            if "time_control_seconds" not in cols:
                conn.execute(
                    "ALTER TABLE games ADD COLUMN time_control_seconds INTEGER NOT NULL DEFAULT 0"
                )
            if "increment_seconds" not in cols:
                conn.execute(
                    "ALTER TABLE games ADD COLUMN increment_seconds INTEGER NOT NULL DEFAULT 0"
                )
            if "white_time_ms" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN white_time_ms INTEGER")
            if "black_time_ms" not in cols:
                conn.execute("ALTER TABLE games ADD COLUMN black_time_ms INTEGER")

    def get_profile(self) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT rating, peak_rating, games_rated, wins, losses, draws, elo_bump
                FROM profile WHERE id = 1
                """
            ).fetchone()
        data = dict(row)
        data["next_opponent_elo"] = max(
            600, min(2600, int(data["rating"]) + int(data["elo_bump"]))
        )
        return data

    def update_profile(
        self,
        *,
        rating: int | None = None,
        elo_bump: int | None = None,
    ) -> dict[str, Any]:
        current = self.get_profile()
        new_rating = (
            max(600, min(2600, int(rating)))
            if rating is not None
            else int(current["rating"])
        )
        new_bump = (
            max(-400, min(400, int(elo_bump)))
            if elo_bump is not None
            else int(current["elo_bump"])
        )
        new_peak = max(int(current["peak_rating"]), new_rating)
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE profile
                SET rating = ?, peak_rating = ?, elo_bump = ?
                WHERE id = 1
                """,
                (new_rating, new_peak, new_bump),
            )
        return self.get_profile()

    def apply_rated_result(
        self,
        *,
        opponent_elo: int,
        score: float,
    ) -> tuple[int, int, int]:
        """Update player's Elo using standard Elo formula; return (before, after, delta)."""
        profile = self.get_profile()
        before = int(profile["rating"])
        games_rated = int(profile["games_rated"])
        expected = 1.0 / (1.0 + 10.0 ** ((opponent_elo - before) / 400.0))
        k = 32 if games_rated < 20 else 24
        delta = round(k * (score - expected))
        if score == 1.0 and delta < 1:
            delta = 1
        elif score == 0.0 and delta > -1:
            delta = -1
        after = max(600, min(2600, before + delta))
        actual_delta = after - before
        peak = max(int(profile["peak_rating"]), after)
        wins = int(profile["wins"]) + (1 if score == 1.0 else 0)
        losses = int(profile["losses"]) + (1 if score == 0.0 else 0)
        draws = int(profile["draws"]) + (1 if score == 0.5 else 0)
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE profile
                SET rating = ?, peak_rating = ?, games_rated = ?, wins = ?, losses = ?, draws = ?
                WHERE id = 1
                """,
                (after, peak, games_rated + 1, wins, losses, draws),
            )
        return before, after, actual_delta

    def save_game(
        self,
        *,
        game_id: str,
        created_at: str,
        updated_at: str,
        finished_at: str | None,
        name: str,
        player_color: str,
        target_elo: int,
        opponent_name: str,
        result: str,
        termination: str,
        pgn: str,
        starting_fen: str,
        moves_uci: list[str],
        assists: dict[str, int],
        first_peek_move: int | None,
        sighted: bool,
        rated: bool = True,
        rating_before: int | None = None,
        rating_after: int | None = None,
        rating_delta: int | None = None,
        time_control_seconds: int = 0,
        increment_seconds: int = 0,
        white_time_ms: int | None = None,
        black_time_ms: int | None = None,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO games (
                    id, created_at, updated_at, finished_at, name, player_color,
                    target_elo, opponent_name, result, termination, pgn,
                    starting_fen, moves_uci_json, assists_json, first_peek_move, sighted,
                    rated, rating_before, rating_after, rating_delta,
                    time_control_seconds, increment_seconds, white_time_ms, black_time_ms
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    updated_at = excluded.updated_at,
                    finished_at = excluded.finished_at,
                    name = excluded.name,
                    result = excluded.result,
                    termination = excluded.termination,
                    pgn = excluded.pgn,
                    starting_fen = excluded.starting_fen,
                    moves_uci_json = excluded.moves_uci_json,
                    assists_json = excluded.assists_json,
                    first_peek_move = excluded.first_peek_move,
                    sighted = excluded.sighted,
                    rated = excluded.rated,
                    rating_before = excluded.rating_before,
                    rating_after = excluded.rating_after,
                    rating_delta = excluded.rating_delta,
                    time_control_seconds = excluded.time_control_seconds,
                    increment_seconds = excluded.increment_seconds,
                    white_time_ms = excluded.white_time_ms,
                    black_time_ms = excluded.black_time_ms
                """,
                (
                    game_id,
                    created_at,
                    updated_at,
                    finished_at,
                    name,
                    player_color,
                    target_elo,
                    opponent_name,
                    result,
                    termination,
                    pgn,
                    starting_fen,
                    json.dumps(moves_uci),
                    json.dumps(assists, sort_keys=True),
                    first_peek_move,
                    int(sighted),
                    int(rated),
                    rating_before,
                    rating_after,
                    rating_delta,
                    int(time_control_seconds),
                    int(increment_seconds),
                    white_time_ms,
                    black_time_ms,
                ),
            )

    def _hydrate(self, row: sqlite3.Row) -> dict[str, Any]:
        item = dict(row)
        item["assists"] = json.loads(item.pop("assists_json"))
        item["moves_uci"] = json.loads(item.pop("moves_uci_json"))
        item["sighted"] = bool(item["sighted"])
        item["rated"] = bool(item.get("rated", 1))
        item["assist_total"] = sum(item["assists"].values())
        item["plies"] = len(item["moves_uci"])
        item["is_over"] = item["result"] != "*" or item["finished_at"] is not None
        return item

    def list_games(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, created_at, updated_at, finished_at, name, player_color,
                       target_elo, opponent_name, result, termination, pgn,
                       starting_fen, moves_uci_json, assists_json, first_peek_move, sighted,
                       rated, rating_before, rating_after, rating_delta,
                       time_control_seconds, increment_seconds, white_time_ms, black_time_ms
                FROM games
                ORDER BY CASE WHEN updated_at = '' THEN created_at ELSE updated_at END DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [self._hydrate(row) for row in rows]

    def get_game(self, game_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT id, created_at, updated_at, finished_at, name, player_color,
                       target_elo, opponent_name, result, termination, pgn,
                       starting_fen, moves_uci_json, assists_json, first_peek_move, sighted,
                       rated, rating_before, rating_after, rating_delta,
                       time_control_seconds, increment_seconds, white_time_ms, black_time_ms
                FROM games
                WHERE id = ?
                """,
                (game_id,),
            ).fetchone()
        if row is None:
            return None
        return self._hydrate(row)

    def delete_game(self, game_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM games WHERE id = ?", (game_id,))
            return cur.rowcount > 0

    def get_review(self, game_id: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT review_json FROM games WHERE id = ?",
                (game_id,),
            ).fetchone()
        if row is None or not row["review_json"]:
            return None
        return json.loads(row["review_json"])

    def save_review(self, game_id: str, review: dict[str, Any] | None) -> None:
        payload = json.dumps(review) if review is not None else None
        with self._connect() as conn:
            conn.execute(
                "UPDATE games SET review_json = ? WHERE id = ?",
                (payload, game_id),
            )
