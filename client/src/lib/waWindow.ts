/**
 * Points the window an E-Bill tap opened at the WhatsApp link, or opens one. false = nothing could be
 * opened (the caller then offers an "Open WhatsApp" action that runs from a fresh click).
 *
 * The caller must open `popup` with `window.open("", "_blank")` synchronously inside the tap, BEFORE
 * any await — popup blockers only allow a window opened during the user's click.
 */
export function openWaWindow(popup: Window | null, url: string): boolean {
  if (popup && !popup.closed) { popup.location.href = url; return true; }
  const w = window.open(url, "_blank");
  // Electron denies window.open() and hands the link to the system browser itself, so a null return there is
  // not "blocked".
  return !!w || !!window.electronAPI?.isElectron;
}
