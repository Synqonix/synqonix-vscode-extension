import * as vscode from "vscode";
import { SynqonixError } from "../core/api";
import { formatMinutes } from "../core/format";
import { describeSelection } from "../core/selection";
import { entriesFor, entryDetail, entryLabel, groupByDay, weekMinutes, weekStart, type Day } from "../core/timesheet";
import type { TimeEntry } from "../api/types";
import type { State } from "./state";

export class TimeEntryItem extends vscode.TreeItem {
  constructor(readonly entry: TimeEntry) {
    super(entryLabel(entry), vscode.TreeItemCollapsibleState.None);
    this.description = entryDetail(entry);
    this.iconPath = new vscode.ThemeIcon("clock");
    this.contextValue = "timeEntry";
    this.tooltip = `${new Date(entry.startedAt).toLocaleString()} · ${formatMinutes(entry.minutes)}${entry.note ? `\n${entry.note}` : ""}`;
    this.command = { command: "synqonix.openTask", title: "Open task", arguments: [entry.taskKey] };
  }
}

class DayItem extends vscode.TreeItem {
  constructor(readonly day: Day) {
    super(day.label, vscode.TreeItemCollapsibleState.Expanded);
    this.description = formatMinutes(day.minutes);
    this.contextValue = "timeDay";
  }
}

type Node = TimeEntryItem | DayItem | vscode.TreeItem;

/** "My time": the last two weeks of your logged time by day, narrowed to the chosen projects (all your time for "all projects"). */
export class TimeTree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(private readonly state: State) {
    state.changed.event(() => this.refresh());
  }

  refresh() { this.emitter.fire(undefined); }
  getTreeItem(n: Node) { return n; }

  async getChildren(parent?: Node): Promise<Node[]> {
    if (parent instanceof DayItem) return parent.day.entries.map((e) => new TimeEntryItem(e));
    if (parent) return [];
    const s = this.state;
    const ws = s.workspace;
    if (!s.signedIn || !ws) return [];
    try {
      const now = new Date();
      const from = new Date(weekStart(now).getTime() - 7 * 86_400_000);
      const all = await s.service.myTime(ws.id, from.toISOString(), new Date(now.getTime() + 86_400_000).toISOString());
      const entries = entriesFor(all, s.selection);
      const days = groupByDay(entries, now);
      const head = new vscode.TreeItem(`This week: ${formatMinutes(weekMinutes(entries, now))}`);
      head.iconPath = new vscode.ThemeIcon("graph");
      head.description = s.selection?.mode === "some" ? describeSelection(s.selection) : "all projects";
      const log = new vscode.TreeItem("Log time…");
      log.iconPath = new vscode.ThemeIcon("add");
      log.command = { command: "synqonix.logTime", title: "Log time" };
      return [head, ...days.map((d) => new DayItem(d)), ...(days.length === 0 ? [new vscode.TreeItem("No time logged yet")] : []), log];
    } catch (e) {
      if (e instanceof SynqonixError && e.kind === "unauthorized") {
        await vscode.commands.executeCommand("synqonix.handleUnauthorized");
        return [];
      }
      const err = new vscode.TreeItem(e instanceof Error ? e.message : "Could not load");
      err.iconPath = new vscode.ThemeIcon("error");
      err.command = { command: "synqonix.refresh", title: "Retry" };
      return [err];
    }
  }
}
