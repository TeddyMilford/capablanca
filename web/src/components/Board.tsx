import { useEffect, useRef } from "react";
import { Chessground } from "@lichess-org/chessground";
import type { Api } from "@lichess-org/chessground/api";
import type { Config } from "@lichess-org/chessground/config";
import type { Key } from "@lichess-org/chessground/types";
import type { Color } from "../api";

interface BoardProps {
  fen: string;
  orientation: Color;
  turn: Color;
  legalDests: Record<string, string[]>;
  lastMove: [string, string] | null;
  inCheck: boolean;
  interactive: boolean;
  resetKey?: number;
  onMove: (uci: string) => void;
}

export function Board({
  fen,
  orientation,
  turn,
  legalDests,
  lastMove,
  inCheck,
  interactive,
  resetKey = 0,
  onMove,
}: BoardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const apiRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;
  const lastAppliedFenRef = useRef<string | null>(null);
  const lastResetKeyRef = useRef<number>(resetKey);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const api = Chessground(el, {
      coordinates: true,
      animation: { enabled: true, duration: 220 },
      drawable: { enabled: true },
    });
    apiRef.current = api;
    lastAppliedFenRef.current = null;
    return () => {
      api.destroy();
      apiRef.current = null;
    };
  }, []);

  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;

    const dests = new Map<Key, Key[]>();
    if (interactive) {
      for (const [from, tos] of Object.entries(legalDests)) {
        dests.set(from as Key, tos as Key[]);
      }
    }

    const shouldSyncPosition =
      fen !== lastAppliedFenRef.current || resetKey !== lastResetKeyRef.current;

    const config: Config = {
      orientation,
      turnColor: turn,
      check: inCheck,
      viewOnly: !interactive,
      movable: {
        free: false,
        color: interactive ? turn : undefined,
        dests,
        events: {
          after: (orig, dest) => {
            onMoveRef.current(`${orig}${dest}`);
          },
        },
      },
    };

    if (shouldSyncPosition) {
      config.fen = fen;
      config.lastMove = lastMove
        ? ([lastMove[0], lastMove[1]] as [Key, Key])
        : undefined;
      lastAppliedFenRef.current = fen;
      lastResetKeyRef.current = resetKey;
    }

    api.set(config);
  }, [fen, orientation, turn, legalDests, lastMove, inCheck, interactive, resetKey]);

  return <div ref={containerRef} className="cg-wrap" />;
}
