from __future__ import annotations

import chess
from fastapi.testclient import TestClient

from app.db import Database
from app.game import parse_move
from app.main import create_app
from app.opponent import Maia3Opponent, Opponent


class FirstLegalOpponent(Opponent):
    name = "fake"

    def choose_move(
        self, board: chess.Board, target_elo: int, opponent_elo: int | None = None
    ) -> chess.Move:
        return next(iter(board.legal_moves))


def test_parse_move_san_uci_and_castling():
    board = chess.Board()
    assert parse_move(board, "e4") == chess.Move.from_uci("e2e4")
    assert parse_move(board, "e2e4") == chess.Move.from_uci("e2e4")
    assert parse_move(board, "nf3") == chess.Move.from_uci("g1f3")

    # Castling with 0-0
    castle_board = chess.Board("r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1")
    assert parse_move(castle_board, "0-0") == chess.Move.from_uci("e1g1")
    assert parse_move(castle_board, "o-o-o") == chess.Move.from_uci("e1c1")


def test_game_lifecycle_and_sqlite_persistence(tmp_path):
    db = Database(tmp_path / "test.db")
    app = create_app(db=db, opponent=FirstLegalOpponent())
    client = TestClient(app)

    res = client.post(
        "/api/games",
        json={"player_color": "white", "target_elo": 1500, "rated": False},
    )
    assert res.status_code == 200
    game = res.json()
    game_id = game["id"]
    assert game["turn"] == "white"
    assert game["moves"] == []
    assert "e2" in game["legal_dests"]

    # Illegal move rejected by server
    bad = client.post(f"/api/games/{game_id}/move", json={"move": "Ke2"})
    assert bad.status_code == 400

    # Valid SAN move -> engine replies
    mv = client.post(f"/api/games/{game_id}/move", json={"move": "e4"})
    assert mv.status_code == 200
    data = mv.json()
    assert data["player_move_san"] == "e4"
    assert data["opponent_move_san"] is not None
    assert len(data["moves"]) == 2

    # Peek records assist and first_peek_move
    pk = client.post(f"/api/games/{game_id}/peek")
    assert pk.status_code == 200
    assert pk.json()["assists"]["peek"] == 1
    assert pk.json()["first_peek_move"] == 2

    # Undo pops both plies and increments undo assist
    un = client.post(f"/api/games/{game_id}/undo")
    assert un.status_code == 200
    assert un.json()["moves"] == []
    assert un.json()["assists"]["undo"] == 1

    # Resign saves to SQLite
    rs = client.post(f"/api/games/{game_id}/resign")
    assert rs.status_code == 200
    assert rs.json()["is_over"] is True
    assert rs.json()["result"] == "0-1"

    saved = db.get_game(game_id)
    assert saved is not None
    assert saved["result"] == "0-1"
    assert saved["termination"] == "resign"
    assert saved["first_peek_move"] == 2
    assert saved["assists"] == {"peek": 1, "undo": 1}
    assert "[Result \"0-1\"]" in saved["pgn"]


def test_black_player_gets_opponent_opening_move(tmp_path):
    db = Database(tmp_path / "test.db")
    app = create_app(db=db, opponent=FirstLegalOpponent())
    client = TestClient(app)

    res = client.post("/api/games", json={"player_color": "black", "target_elo": 1200})
    assert res.status_code == 200
    game = res.json()
    assert game["turn"] == "black"
    assert len(game["moves"]) == 1
    assert game["opponent_move_san"] == game["moves"][0]


def test_maia3_opponent_smoke():
    opp = Maia3Opponent(model_alias="maia3-5m", device="cpu")
    board = chess.Board()
    move = opp.choose_move(board, target_elo=1500)
    assert move in board.legal_moves

    # Defaults must sample the full policy. Argmax / low temperature / top-p
    # truncation make Maia play ~270 Elo above its nominal rating.
    assert opp.temperature == 1.0
    assert opp.top_p == 1.0

    # Conditioning on the player's rating is accepted.
    board.push_san("e4")
    move = opp.choose_move(board, target_elo=1500, opponent_elo=1169)
    assert move in board.legal_moves


def test_game_persists_across_server_restart_and_save_delete(tmp_path):
    db_path = tmp_path / "restart.db"

    # First server instance: create game, play a move, save a label
    app1 = create_app(db=Database(db_path), opponent=FirstLegalOpponent())
    c1 = TestClient(app1)
    g = c1.post("/api/games", json={"player_color": "white", "target_elo": 1600}).json()
    gid = g["id"]

    mv1 = c1.post(f"/api/games/{gid}/move", json={"move": "e4"}).json()
    assert len(mv1["moves"]) == 2
    assert mv1["before_reply"]["moves"] == ["e4"]

    saved = c1.post(f"/api/games/{gid}/save", json={"name": "Sunday opener"}).json()
    assert saved["name"] == "Sunday opener"

    # Brand new server instance (simulating server restart + browser refresh)
    app2 = create_app(db=Database(db_path), opponent=FirstLegalOpponent())
    c2 = TestClient(app2)

    reloaded = c2.get(f"/api/games/{gid}").json()
    assert reloaded["id"] == gid
    assert reloaded["name"] == "Sunday opener"
    assert reloaded["moves"] == mv1["moves"]
    assert reloaded["fen"] == mv1["fen"]
    assert reloaded["is_over"] is False

    # Can keep playing on the reloaded game
    mv2 = c2.post(f"/api/games/{gid}/move", json={"move": "d4"}).json()
    assert len(mv2["moves"]) == 4

    # Appears in saved games list
    listing = c2.get("/api/games").json()["games"]
    assert any(item["id"] == gid and item["name"] == "Sunday opener" for item in listing)

    # Delete removes it cleanly
    d = c2.delete(f"/api/games/{gid}")
    assert d.status_code == 200
    assert c2.get(f"/api/games/{gid}").status_code == 404


def test_random_color_custom_fen_promotions_and_ply_fens(tmp_path):
    db_path = tmp_path / "fen.db"
    app = create_app(db=Database(db_path), opponent=FirstLegalOpponent())
    client = TestClient(app)

    # Random color resolves to white or black
    rnd = client.post("/api/games", json={"player_color": "random", "target_elo": 1500})
    assert rnd.status_code == 200
    assert rnd.json()["player_color"] in ("white", "black")

    # Invalid FEN rejected
    bad_fen = client.post(
        "/api/games",
        json={"player_color": "white", "target_elo": 1500, "starting_fen": "not-a-fen"},
    )
    assert bad_fen.status_code == 400

    # Custom FEN with a legal promotion on a7->a8
    promo_fen = "4k3/P7/8/8/8/8/8/4K3 w - - 0 1"
    g = client.post(
        "/api/games",
        json={"player_color": "white", "target_elo": 1500, "starting_fen": promo_fen},
    ).json()
    assert g["starting_fen"] == promo_fen
    assert g["promotion_dests"] == ["a7a8"]
    assert g["ply_fens"] == [promo_fen]
    assert g["material"]["diff"] == 1

    # Promote to queen and verify ply_fens + restart persistence
    mv = client.post(f"/api/games/{g['id']}/move", json={"move": "a7a8q"}).json()
    assert mv["player_move_san"] in ("a8=Q", "a8=Q+")
    assert len(mv["ply_fens"]) == len(mv["moves"]) + 1
    assert mv["ply_fens"][0] == promo_fen

    app2 = create_app(db=Database(db_path), opponent=FirstLegalOpponent())
    c2 = TestClient(app2)
    reloaded = c2.get(f"/api/games/{g['id']}").json()
    assert reloaded["starting_fen"] == promo_fen
    assert reloaded["fen"] == mv["fen"]


def test_pgn_import_and_export(tmp_path):
    db = Database(tmp_path / "pgn.db")
    app = create_app(db=db, opponent=FirstLegalOpponent())
    client = TestClient(app)

    pgn_text = """
[Event "Ruy Lopez Study"]
[White "Morphy"]
[Black "Anderssen"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6
"""
    res = client.post(
        "/api/games/import-pgn",
        json={"pgn": pgn_text, "player_color": "white", "target_elo": 1800},
    )
    assert res.status_code == 200
    g = res.json()
    assert g["name"] == "Morphy vs Anderssen"
    assert g["moves"] == ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"]
    assert g["turn"] == "white"
    assert len(g["ply_fens"]) == 7

    # Single-game .pgn download
    single = client.get(f"/api/games/{g['id']}/pgn")
    assert single.status_code == 200
    assert "application/x-chess-pgn" in single.headers["content-type"]
    assert "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6" in single.text

    # Multi-game .pgn export
    g2 = client.post("/api/games", json={"player_color": "white", "target_elo": 1500}).json()
    client.post(f"/api/games/{g2['id']}/move", json={"move": "d4"})
    exported = client.get("/api/games/export.pgn")
    assert exported.status_code == 200
    assert "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6" in exported.text
    assert "1. d4" in exported.text


def test_elo_ladder_auto_bump_and_rating_updates(tmp_path: Path) -> None:
    db = Database(tmp_path / "ladder.db")
    app = create_app(db=db, opponent=FirstLegalOpponent())
    client = TestClient(app)

    # Default profile is 1200 with +25 bump -> next opponent 1225
    prof = client.get("/api/profile").json()
    assert prof["rating"] == 1200
    assert prof["elo_bump"] == 25
    assert prof["next_opponent_elo"] == 1225

    # Creating a game without target_elo automatically uses rating + 25
    g1 = client.post("/api/games", json={"player_color": "white"}).json()
    assert g1["target_elo"] == 1225
    assert g1["rated"] is True

    # Play a move and resign -> rating drops once
    client.post(f"/api/games/{g1['id']}/move", json={"move": "e4"})
    resigned = client.post(f"/api/games/{g1['id']}/resign").json()
    assert resigned["rating_before"] == 1200
    assert resigned["rating_delta"] < 0
    assert resigned["rating_after"] == 1200 + resigned["rating_delta"]

    # Re-saving the finished game does not double-apply rating change
    after_save = client.post(f"/api/games/{g1['id']}/save", json={"name": "Loss 1"}).json()
    assert after_save["rating_after"] == resigned["rating_after"]
    prof2 = client.get("/api/profile").json()
    assert prof2["rating"] == resigned["rating_after"]
    assert prof2["losses"] == 1
    assert prof2["next_opponent_elo"] == prof2["rating"] + 25

    # Calibrating rating updates next_opponent_elo
    prof3 = client.post("/api/profile", json={"rating": 1400, "elo_bump": 25}).json()
    assert prof3["rating"] == 1400
    assert prof3["next_opponent_elo"] == 1425
    g2 = client.post("/api/games", json={"player_color": "white"}).json()
    assert g2["target_elo"] == 1425


def test_practice_vs_rated_and_stockfish_review_quiz(tmp_path) -> None:
    db = Database(tmp_path / "review.db")
    app = create_app(db=db, opponent=FirstLegalOpponent())
    client = TestClient(app)

    # Rated games allow undo, mid-game review and eval bar, and still count for Elo
    rated = client.post(
        "/api/games",
        json={"player_color": "white", "target_elo": 1500, "rated": True},
    ).json()
    client.post(f"/api/games/{rated['id']}/move", json={"move": "e4"})
    client.post(f"/api/games/{rated['id']}/move", json={"move": "d4"})
    undone = client.post(f"/api/games/{rated['id']}/undo")
    assert undone.status_code == 200
    assert undone.json()["assists"]["undo"] == 1
    assert client.post(f"/api/games/{rated['id']}/review").status_code in (200, 503)
    assert client.get(f"/api/games/{rated['id']}/eval").status_code in (200, 503)
    finished = client.post(f"/api/games/{rated['id']}/resign").json()
    assert finished["rating_delta"] is not None and finished["rating_delta"] < 0

    # Practice game allows mid-game Stockfish review (and imported PGN is unrated/practice)
    blunder_pgn = "1. e4 e5 2. Qh5 Nf6 3. Qg4 Nxg4"
    imported = client.post(
        "/api/games/import-pgn",
        json={"pgn": blunder_pgn, "player_color": "white", "rated": False},
    ).json()
    assert imported["rated"] is False

    # Run Stockfish review: should detect 3. Qg4 blunder and hide the answer while pending
    rev_res = client.post(f"/api/games/{imported['id']}/review")
    assert rev_res.status_code == 200
    review = rev_res.json()["review"]
    assert review["total"] >= 1
    qg4 = next((m for m in review["mistakes"] if m["played_san"] == "Qg4"), None)
    assert qg4 is not None
    assert qg4["severity"] == "blunder"
    assert qg4["status"] == "pending"
    assert "best_san" not in qg4
    assert "best_uci" not in qg4
    assert qg4["hint"]

    # Re-playing the blunder is rejected with same_as_played
    same = client.post(
        f"/api/games/{imported['id']}/review/{qg4['id']}/try",
        json={"move": "Qg4"},
    )
    assert same.status_code == 200
    assert same.json()["result"]["correct"] is False
    assert same.json()["result"]["same_as_played"] is True

    # Playing Qxe5+ (winning the e5 pawn with check) solves the quiz and reveals engine line
    solved = client.post(
        f"/api/games/{imported['id']}/review/{qg4['id']}/try",
        json={"move": "Qxe5+"},
    )
    assert solved.status_code == 200
    assert solved.json()["result"]["correct"] is True
    updated_qg4 = solved.json()["review"]["mistakes"][qg4["id"]]
    assert updated_qg4["status"] == "solved"
    assert updated_qg4["best_san"]
    assert len(updated_qg4["best_line_san"]) >= 1

    # Persisted across GET /review + eval bar + scorecard
    cached = client.get(f"/api/games/{imported['id']}/review").json()["review"]
    assert cached["solved"] >= 1
    assert cached["mistakes"][qg4["id"]]["status"] == "solved"
    assert len(cached["ply_evals"]) == len(imported["moves"]) + 1
    assert cached["scorecard"] is not None
    assert 0.0 <= cached["scorecard"]["white"]["accuracy"] <= 100.0
    assert cached["scorecard"]["white"]["counts"]["blunder"] >= 1
    assert len(cached["scorecard"]["ply_classifications"]) == len(imported["moves"])

    ev = client.get(f"/api/games/{imported['id']}/eval").json()
    assert ev["cp_white"] < -200
    assert 0.0 <= ev["white_pct"] <= 100.0


def test_clocks_increment_flag_and_abort(tmp_path) -> None:
    db = Database(tmp_path / "clocks.db")
    app = create_app(db=db, opponent=FirstLegalOpponent())
    client = TestClient(app)

    # Create a 5+3 rated game
    g = client.post(
        "/api/games",
        json={
            "player_color": "white",
            "target_elo": 1225,
            "time_control_seconds": 300,
            "increment_seconds": 3,
            "rated": True,
        },
    ).json()
    assert g["white_time_ms"] == 300_000
    assert g["black_time_ms"] == 300_000
    assert g["can_abort"] is True
    assert '[TimeControl "300+3"]' in g["pgn"]

    # Abort before both sides move -> aborted, no rating change
    aborted = client.post(f"/api/games/{g['id']}/abort").json()
    assert aborted["is_over"] is True
    assert aborted["termination"] == "aborted"
    assert aborted["result"] == "*"
    assert aborted["rating_after"] is None

    # Create another 5+3 game, play 2 moves, verify clock spend + increment and flag
    g2 = client.post(
        "/api/games",
        json={
            "player_color": "white",
            "target_elo": 1225,
            "time_control_seconds": 300,
            "increment_seconds": 3,
            "rated": True,
        },
    ).json()
    # Move 1 (clock starts after first move)
    m1 = client.post(
        f"/api/games/{g2['id']}/move",
        json={"move": "e4", "elapsed_ms": 5000, "opponent_delay_ms": 1000},
    ).json()
    assert m1["can_abort"] is False
    # Move 2: player spends 10s, gets +3s increment -> 300_000 - 10_000 + 3_000 = 293_000
    m2 = client.post(
        f"/api/games/{g2['id']}/move",
        json={"move": "Nf3", "elapsed_ms": 10000, "opponent_delay_ms": 1000},
    ).json()
    assert m2["white_time_ms"] == 293_000

    # Flag white -> 0-1 timeout, rated Elo updates
    flagged = client.post(f"/api/games/{g2['id']}/flag", json={"color": "white"}).json()
    assert flagged["is_over"] is True
    assert flagged["termination"] == "timeout"
    assert flagged["result"] == "0-1"
    assert flagged["white_time_ms"] == 0
    assert flagged["rating_delta"] < 0


def test_bot_resigns_when_player_is_winning(tmp_path) -> None:
    import pytest
    from app.review import find_stockfish

    if find_stockfish() is None:
        pytest.skip("Stockfish not installed")

    db = Database(tmp_path / "resign.db")
    client = TestClient(create_app(db=db, opponent=FirstLegalOpponent()))
    queen_up = "1nb1kbn1/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w Q - 0 1"  # queen + both rooks up

    # Threshold off: bot keeps playing even when lost.
    g = client.post("/api/games", json={"player_color": "white", "starting_fen": queen_up}).json()
    res = client.post(f"/api/games/{g['id']}/move", json={"move": "e4", "bot_resign_pct": 0}).json()
    assert res["is_over"] is False
    assert res["opponent_move_san"] is not None

    # Threshold on: bot resigns instead of replying.
    g = client.post("/api/games", json={"player_color": "white", "starting_fen": queen_up}).json()
    res = client.post(f"/api/games/{g['id']}/move", json={"move": "e4", "bot_resign_pct": 95}).json()
    assert res["is_over"] is True
    assert res["termination"] == "resign"
    assert res["result"] == "1-0"
    assert res["opponent_move_san"] is None

    # Survives a reload from the database (resignation attributed to the bot).
    reloaded = create_app(db=db, opponent=FirstLegalOpponent())
    again = TestClient(reloaded).get(f"/api/games/{g['id']}").json()
    assert again["result"] == "1-0" and again["termination"] == "resign"

    # Even position: no resignation.
    g = client.post("/api/games", json={"player_color": "white"}).json()
    res = client.post(f"/api/games/{g['id']}/move", json={"move": "e4", "bot_resign_pct": 95}).json()
    assert res["is_over"] is False


def test_analysis_free_play_endpoint(tmp_path) -> None:
    client = TestClient(create_app(db=Database(tmp_path / "a.db"), opponent=FirstLegalOpponent()))
    start = chess.STARTING_FEN

    root = client.post("/api/analysis", json={"fen": start}).json()
    assert root["san"] is None and root["turn"] == "white"
    assert "e2" in root["legal_dests"]

    # Both sides can move; typed SAN works.
    a = client.post("/api/analysis", json={"fen": start, "move": "e4"}).json()
    assert a["san"] == "e4" and a["turn"] == "black" and a["last_move"] == ["e2", "e4"]
    b = client.post("/api/analysis", json={"fen": a["fen"], "move": "e7e5"}).json()
    assert b["san"] == "e5" and b["turn"] == "white"

    # Illegal moves and bad FENs are rejected without side effects.
    assert client.post("/api/analysis", json={"fen": start, "move": "Ke2"}).status_code == 400
    assert client.post("/api/analysis", json={"fen": "nonsense"}).status_code == 400
    assert client.get("/api/games").json()["games"] == []
