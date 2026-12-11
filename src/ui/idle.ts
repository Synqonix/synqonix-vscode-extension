import * as vscode from "vscode";
import { checkIdle, minutesAfterDiscard, recordActivity, startIdle, type IdleState } from "../core/idle";
import type { State } from "./state";

const HEARTBEAT_MS = 30_000;

/**
 * While a timer runs, watches for the developer going away. After `synqonix.timer.idleMinutes`
 * without typing, moving the cursor, scrolling or switching editors or windows (or after the
 * computer slept) it asks whether to keep that time.
 */
export class IdleWatcher implements vscode.Disposable {
  private idle: IdleState = startIdle(Date.now());
  private readonly subs: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setInterval>;
  private asking = false;

  constructor(private readonly state: State, private readonly afterChange: () => Promise<void>) {
    const touch = () => { this.idle = recordActivity(this.idle, Date.now()); };
    this.subs.push(
      vscode.window.onDidChangeTextEditorSelection(touch),
      vscode.window.onDidChangeTextEditorVisibleRanges(touch),
      vscode.window.onDidChangeActiveTextEditor(touch),
      vscode.workspace.onDidChangeTextDocument(touch),
      vscode.window.onDidChangeWindowState(touch),
    );
    this.timer = setInterval(() => void this.tick(), HEARTBEAT_MS);
  }

  private async tick(now = Date.now()) {
    const s = this.state;
    if (!s.signedIn || !s.timerRunning) { this.idle = startIdle(now); return; }
    const r = checkIdle(this.idle, now, s.setting("timer.idleMinutes", 10));
    this.idle = r.state;
    if (r.idleMinutes === null || this.asking) return;
    this.asking = true;
    try { await this.ask(r.idleMinutes); } finally { this.asking = false; this.idle = startIdle(Date.now()); }
  }

  private async ask(idleMinutes: number) {
    const s = this.state;
    const key = s.timerKey;
    const ws = s.workspace;
    if (!key || !ws) return;
    const choice = await vscode.window.showWarningMessage(
      `Synqonix: the timer on ${key} kept running for ${idleMinutes} minutes with no activity. What should happen to that time?`,
      "Keep it", "Discard it", "Discard and stop",
    );
    if (choice !== "Discard it" && choice !== "Discard and stop") return;
    // Stop, shorten the entry by the idle time, and start again unless asked to stop.
    const done = await s.service.stopTimer(ws.id);
    if (done) {
      const left = minutesAfterDiscard(done.minutes, idleMinutes);
      if (left < 1) await s.service.deleteTime(ws.id, done.taskKey, done.id);
      else await s.service.updateTime(ws.id, done.taskKey, done.id, { minutes: left });
    }
    if (choice === "Discard it") await s.service.startTimer(ws.id, key);
    await this.afterChange();
  }

  dispose() {
    clearInterval(this.timer);
    this.subs.forEach((x) => x.dispose());
  }
}
