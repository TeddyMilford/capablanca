import { useEffect, useState } from "react";
import { Checkbox } from "./components/Field";
import { Play, type AppView } from "./Play";

function loadNightMode(): boolean {
  const saved = window.localStorage.getItem("night_mode");
  if (saved === null) return true;
  return saved === "true";
}

function readHashRoute(): { view: AppView; openGames: boolean } {
  const hash = window.location.hash.replace(/^#/, "").toLowerCase();
  if (hash === "play") return { view: "play", openGames: false };
  if (hash === "games") return { view: "play", openGames: true };
  return { view: "home", openGames: false };
}

export function App() {
  const [nightMode, setNightMode] = useState<boolean>(loadNightMode);
  const initialRoute = readHashRoute();
  const [view, setViewState] = useState<AppView>(initialRoute.view);
  const [openGamesSignal, setOpenGamesSignal] = useState<number>(
    initialRoute.openGames ? 1 : 0
  );

  const navigate = (nextView: AppView, openGames = false) => {
    setViewState(nextView);
    if (openGames) {
      setOpenGamesSignal((n) => n + 1);
      if (window.location.hash !== "#games") window.location.hash = "games";
    } else {
      const targetHash = nextView === "play" ? "#play" : "#home";
      if (window.location.hash !== targetHash) window.location.hash = targetHash;
    }
  };

  useEffect(() => {
    const onHashChange = () => {
      const route = readHashRoute();
      setViewState(route.view);
      if (route.openGames) setOpenGamesSignal((n) => n + 1);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("night", nightMode);
    window.localStorage.setItem("night_mode", String(nightMode));
  }, [nightMode]);

  return (
    <div className="max-w-[1380px] mx-auto px-5 py-1.5">
      <header className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-2 border-b border-[var(--page-border)]">
        <div className="flex items-baseline gap-3">
          <a
            href="#home"
            onClick={(e) => {
              e.preventDefault();
              navigate("home");
            }}
            className="!no-underline !text-[var(--page-fg)] font-bold text-[15px]"
          >
            Capablanca
          </a>
          <nav className="flex items-center gap-2 text-[13px]">
            <a
              href="#home"
              onClick={(e) => {
                e.preventDefault();
                navigate("home");
              }}
              className={view === "home" ? "font-bold" : ""}
            >
              new game
            </a>
            <span className="text-[var(--page-muted)]">|</span>
            <a
              href="#play"
              onClick={(e) => {
                e.preventDefault();
                navigate("play");
              }}
              className={view === "play" ? "font-bold" : ""}
            >
              board
            </a>
            <span className="text-[var(--page-muted)]">|</span>
            <a
              href="#games"
              onClick={(e) => {
                e.preventDefault();
                navigate("play", true);
              }}
            >
              games &amp; import
            </a>
            <span className="text-[var(--page-muted)]">|</span>
            <span className="text-[var(--page-muted)]" title="Milestone 4">
              puzzles
            </span>
            <span className="text-[var(--page-muted)]">|</span>
            <span className="text-[var(--page-muted)]" title="Milestone 5">
              drills
            </span>
            <span className="text-[var(--page-muted)]">|</span>
            <span className="text-[var(--page-muted)]" title="Milestone 6">
              log
            </span>
          </nav>
        </div>
        <div className="flex items-center gap-3 text-[12px]">
          <Checkbox
            label="night mode"
            checked={nightMode}
            onChange={(e) => setNightMode(e.target.checked)}
          />
          <span className="text-[var(--page-muted)]">local · maia3-5m</span>
        </div>
      </header>

      <main>
        <Play
          view={view}
          onChangeView={(v) => navigate(v)}
          openGamesSignal={openGamesSignal}
          onSetNightMode={setNightMode}
        />
      </main>
    </div>
  );
}
