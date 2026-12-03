import { Window } from "./Window";

interface StatusBarProps {
  listening: boolean;
  lastTranscript: string;
  lastMoveSpoken: string;
  assistCount: number;
}

export function StatusBar({
  listening,
  lastTranscript,
  lastMoveSpoken,
  assistCount,
}: StatusBarProps) {
  return (
    <Window title="voice & status" className="mt-3">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 text-[12px]">
        <div className="win-sunken-face px-2 py-0.5 truncate">
          mic: <strong>{listening ? "listening" : "idle"}</strong>
        </div>
        <div className="win-sunken-face px-2 py-0.5 truncate">
          heard: {lastTranscript || "—"}
        </div>
        <div className="win-sunken-face px-2 py-0.5 truncate">
          last move: <strong>{lastMoveSpoken || "—"}</strong>
        </div>
        <div className="win-sunken-face px-2 py-0.5 truncate">
          assists: <strong>{assistCount}</strong>
        </div>
      </div>
    </Window>
  );
}
