import * as vscode from "vscode";
import type { Notification } from "../api/types";
import { cachedLoad } from "../core/cache";
import { SynqonixError } from "../core/api";
import { ageLabel, notificationIcon } from "../core/notifications";
import type { State } from "./state";

export class NotificationItem extends vscode.TreeItem {
  constructor(readonly notification: Notification, now: number) {
    super(notification.title, vscode.TreeItemCollapsibleState.None);
    this.description = `${ageLabel(notification.surfacedAt, now)}${notification.read ? "" : " · new"}`;
    this.iconPath = new vscode.ThemeIcon(notificationIcon(notification.type));
    this.contextValue = notification.read ? "notificationRead" : "notificationUnread";
    this.tooltip = [notification.title, notification.body].filter(Boolean).join("\n");
    this.command = { command: "synqonix.openNotification", title: "Open", arguments: [notification] };
  }
}

/** The inbox: recent notifications of the Synqonix workspace (whichever projects are chosen), with an unread badge. */
export class InboxTree implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly emitter = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  /** Shown on the view (and the activity bar icon). */
  unread = 0;
  onUnread: (count: number) => void = () => undefined;

  constructor(private readonly state: State) {
    state.changed.event(() => this.refresh());
  }

  refresh() { this.emitter.fire(undefined); }
  getTreeItem(n: vscode.TreeItem) { return n; }

  async getChildren(): Promise<vscode.TreeItem[]> {
    const s = this.state;
    const ws = s.workspace;
    if (!s.signedIn || !ws) return this.setUnread(0, []);
    try {
      const { data, staleSince } = await cachedLoad<Notification[]>(s.cache, `inbox:${ws.id}`, () => s.service.inbox(ws.id));
      const now = Date.now();
      const out: vscode.TreeItem[] = [];
      if (staleSince !== undefined) {
        const off = new vscode.TreeItem(`Offline — showing data from ${new Date(staleSince).toLocaleTimeString()}`);
        off.iconPath = new vscode.ThemeIcon("cloud-offline");
        out.push(off);
      }
      const unread = data.filter((n) => !n.read).length;
      if (unread > 0) {
        const all = new vscode.TreeItem(`Mark all ${unread} as read`);
        all.iconPath = new vscode.ThemeIcon("check-all");
        all.command = { command: "synqonix.markAllNotificationsRead", title: "Mark all read" };
        out.push(all);
      }
      out.push(...data.map((n) => new NotificationItem(n, now)));
      if (data.length === 0) out.push(new vscode.TreeItem("No notifications"));
      return this.setUnread(unread, out);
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

  private setUnread(count: number, items: vscode.TreeItem[]) {
    if (count !== this.unread) { this.unread = count; this.onUnread(count); }
    return items;
  }
}
