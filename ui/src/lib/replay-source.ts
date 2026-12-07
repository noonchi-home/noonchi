export function selectedReplay(search = location.search): string | null {
  const id = new URLSearchParams(search).get("replay");
  return id && /^[\w-]+$/.test(id) ? id : null;
}

export function replayResource(path: string) {
  const id = selectedReplay();
  return id && path.startsWith("/api/") ? "/api/replays/" + id + path : path;
}
