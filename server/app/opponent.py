from __future__ import annotations

from abc import ABC, abstractmethod
from collections import deque
import threading
import chess


class Opponent(ABC):
    """Abstract interface for a chess opponent (Maia-3 primary, Maia-2 fallback)."""

    name: str = "opponent"

    @abstractmethod
    def choose_move(
        self,
        board: chess.Board,
        target_elo: int,
        opponent_elo: int | None = None,
    ) -> chess.Move:
        """Return a legal move for the side to move on `board`.

        `opponent_elo` is the rating of whoever the engine is playing against;
        engines that model human play can condition on it.
        """


class Maia3Opponent(Opponent):
    """In-process Maia-3 opponent using maia3-5m on CPU.

    Samples every move from Maia's full policy (temperature 1.0, no top-p cut),
    which is how Maia imitates a human at the requested rating. Lower
    temperature or argmax makes it play well above that rating: in head-to-head
    tests, argmax after move 10 with top_p 0.95 scored 83% against pure sampling
    at the same nominal Elo (about +270).
    """

    def __init__(
        self,
        model_alias: str = "maia3-5m",
        device: str = "cpu",
        temperature: float = 1.0,
        top_p: float = 1.0,
    ) -> None:
        self.name = model_alias
        self.model_alias = model_alias
        self.device = device
        self.temperature = temperature
        self.top_p = top_p

        self._lock = threading.Lock()
        self._loaded = False
        self._cfg = None
        self._model = None
        self._all_moves_dict: dict[str, int] = {}
        self._idx_to_move: dict[int, str] = {}

    def _ensure_loaded(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            from maia3.model_registry import resolve_checkpoint_path
            from maia3.uci import load_model, parse_args
            from maia3.utils import get_all_possible_moves

            cfg = parse_args(
                [
                    "--model",
                    self.model_alias,
                    "--device",
                    self.device,
                    "--no-use-amp",
                    "--use-uci-history",
                ]
            )
            try:
                cfg.checkpoint_path = resolve_checkpoint_path(
                    cfg.model_spec,
                    local_files_only=True,
                )
            except Exception:
                cfg.checkpoint_path = resolve_checkpoint_path(
                    cfg.model_spec,
                    local_files_only=False,
                )

            all_moves = get_all_possible_moves()
            self._all_moves_dict = {m: i for i, m in enumerate(all_moves)}
            self._idx_to_move = {i: m for i, m in enumerate(all_moves)}
            self._cfg = cfg
            self._model = load_model(cfg)
            self._loaded = True

    def _build_history(self, board: chess.Board) -> deque:
        from maia3.dataset import tokenize_board

        history: deque = deque(maxlen=self._cfg.history)
        replay = board.root()
        history.append(tokenize_board(replay))
        for move in board.move_stack:
            replay.push(move)
            history.append(tokenize_board(replay))
        return history

    def choose_move(
        self,
        board: chess.Board,
        target_elo: int,
        opponent_elo: int | None = None,
    ) -> chess.Move:
        import torch
        from maia3.dataset import get_historical_tokens, get_legal_moves_mask
        from maia3.uci import sample_from_logits
        from maia3.utils import mirror_move

        if board.is_game_over():
            raise ValueError("Cannot choose a move when the game is over.")

        self._ensure_loaded()
        elo = max(600, min(2600, int(target_elo)))
        oppo_elo = elo if opponent_elo is None else max(600, min(2600, int(opponent_elo)))

        with self._lock, torch.no_grad():
            legal_mask = get_legal_moves_mask(board, self._all_moves_dict)
            history = self._build_history(board)
            tokens = get_historical_tokens(
                history,
                self._cfg,
                base=0.0,
                inc=0.0,
                clk_left_before=0.0,
                clk_ponder=0.0,
            )
            tokens = tokens.unsqueeze(0).to(self.device)
            self_elos = torch.tensor([elo], dtype=torch.long, device=self.device)
            oppo_elos = torch.tensor([oppo_elo], dtype=torch.long, device=self.device)

            logits_move, _, _ = self._model(tokens, self_elos, oppo_elos)
            logits = logits_move[0].float().masked_fill(
                ~legal_mask.to(self.device), float("-inf")
            )
            idx = sample_from_logits(logits, self.temperature, self.top_p)

        move_uci = self._idx_to_move[idx]
        if board.turn == chess.BLACK:
            move_uci = mirror_move(move_uci)
        move = chess.Move.from_uci(move_uci)
        if move not in board.legal_moves:
            # Safety net: should never happen because logits are masked to legal moves.
            return next(iter(board.legal_moves))
        return move
