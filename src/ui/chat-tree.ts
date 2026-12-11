import * as vscode from "vscode";
import type { Channel } from "../api/types";
import { sections } from "../core/chat";
import type { ChatStore } from "./chat-store";
import type { State } from "./state";

export class ChannelItem extends vscode.TreeItem {
  constructor(readonly channel: Channel, title: string, online: boolean) {
    super(title, vscode.TreeItemCollapsibleState.None);
    const parts = [channel.mentionCount ? `@${channel.mentionCount}` : "", channel.unreadCount ? String(channel.unreadCount) : ""].filter(Boolean);
    this.description = parts.join(" · ");
    this.iconPath = new vscode.ThemeIcon(channel.type === "DIRECT" ? (online ? "circle-filled" : "circle-outline") : channel.type === "PRIVATE" ? "lock" : "comment-discussion");
    this.contextValue = "chatChannel";
    this.tooltip = [title, channel.topic].filter(Boolean).join("\n");
    this.command = { command: "synqonix.openChat", title: "Open chat", arguments: [channel.id] };
  }
}

class Section extends vscode.TreeItem {
  constructor(label: string, readonly items: Channel[]) {
    super(label, vscode.TreeItemCollapsibleState.Expanded);
    this.description = String(items.length);
    this.contextValue = "chatSection";
  }
}

type Node = vscode.TreeItem;

/** The Chat sidebar: this workspace's project channels, other channels and direct messages. Ignores the project choice. */
export class ChatTree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  /** Called with the unread total to show on the activity bar icon. */
  onUnread: (count: number) => void = () => undefined;

  constructor(private readonly state: State, private readonly store: ChatStore) {
    store.onDidChange(() => { this.emitter.fire(undefined); this.onUnread(store.unread); });
    state.changed.event(() => void store.load());
  }

  refresh() { void this.store.load(); }
  getTreeItem(n: Node) { return n; }

  async getChildren(parent?: Node): Promise<Node[]> {
    if (parent instanceof Section) return parent.items.map((c) => this.item(c));
    if (parent) return [];
    const s = this.state;
    if (!s.signedIn || !s.workspace) return [];
    await this.store.ensureLoaded();
    const out: Node[] = [];
    if (this.store.error && this.store.channels.length === 0) {
      const err = new vscode.TreeItem(this.store.error);
      err.iconPath = new vscode.ThemeIcon("error");
      err.command = { command: "synqonix.refresh", title: "Retry" };
      return [err];
    }
    if (this.store.staleSince !== undefined) {
      const off = new vscode.TreeItem(`Offline — showing data from ${new Date(this.store.staleSince).toLocaleTimeString()}`);
      off.iconPath = new vscode.ThemeIcon("cloud-offline");
      out.push(off);
    }
    const sec = sections(this.store.channels, s.hidden.ids());
    if (sec.project.length) out.push(new Section("Project channels", sec.project));
    out.push(new Section("Channels", sec.channels));
    out.push(new Section("Direct messages", sec.direct));
    return out;
  }

  private item(c: Channel) {
    const other = c.type === "DIRECT" ? c.participants.find((p) => p.userId !== this.state.me?.id) : undefined;
    return new ChannelItem(c, this.store.title(c).replace(/^# /, ""), !!other && this.store.online.has(other.userId));
  }
}
