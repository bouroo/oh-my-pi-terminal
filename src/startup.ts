export interface SavedTab {
  id: string;
  title: string;
  /** The omp session this tab continues; absent in tabs saved before ids were pinned. */
  sessionId?: string;
}

export interface SavedTabs {
  list: SavedTab[];
  active?: string;
  counter: number;
}

export type StartupAction = "restore" | "new" | "ask";

export interface RestorePlan {
  reopen: SavedTab[];
  counter: number;
  active?: string;
  forget: boolean;
}

// `ask` with nothing saved skips the prompt: a question with no alternative is noise.
export function startupAction(setting: string | undefined, savedCount: number): StartupAction {
  if (setting === "new") return "new";
  if (setting === "ask") return savedCount > 0 ? "ask" : "new";
  return "restore";
}

// `pick` is the answer to the ask prompt; dismissing it keeps sessions rather than discarding them.
export function planRestore(saved: SavedTabs | undefined, action: StartupAction, pick?: string): RestorePlan {
  const useSaved = action === "restore" || (action === "ask" && pick !== "New Session");
  return {
    reopen: useSaved ? saved?.list ?? [] : [],
    counter: saved?.counter ?? 0,
    active: useSaved ? saved?.active : undefined,
    forget: !useSaved && saved !== undefined,
  };
}
