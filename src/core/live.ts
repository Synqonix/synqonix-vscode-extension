/**
 * Live updates from the API over Socket.IO, so notifications and task changes show up at once
 * instead of at the next poll. VS Code-independent; polling stays as the fallback.
 */

/** The parts of a socket.io-client socket this uses (lets tests pass a fake). */
export interface LiveSocket {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, body: unknown, ack?: (res: unknown) => void): unknown;
  disconnect(): unknown;
  readonly connected: boolean;
}

export type SocketFactory = (url: string, token: string) => LiveSocket;

import type { ChatMessageEvent } from "../api/types";

export interface TaskEvent { type: string; taskKey: string; projectId: string; actorId: string; fields?: string[] }

export interface LiveHandlers {
  /** The user's inbox changed (the event carries no content: fetch it). */
  onNotification(): void;
  /** A task changed in the subscribed project. */
  onTask(e: TaskEvent): void;
  /** The person's own timer or time entries changed somewhere (another window, the web app). */
  onTimer?(): void;
  /** The socket connected again after a drop: events sent meanwhile were missed, so refetch what is shown. */
  onReconnect?(): void;
  onStatus?(connected: boolean): void;
  /** A message was posted, edited, deleted or reacted to in a chat the person follows or watches. */
  onChatMessage?(e: ChatMessageEvent): void;
  /** The person read a chat elsewhere. */
  onChatRead?(e: { channelId: string; seq: number }): void;
  /** Chats were created, renamed, joined or left. */
  onChannelsChanged?(): void;
  onTyping?(e: { channelId: string; userId: string }): void;
  onPresence?(e: { userId: string; online: boolean }): void;
}

export class LiveConnection {
  private socket: LiveSocket | undefined;
  private projectIds = new Set<string>();
  private connectedOnce = false;
  private channels = new Map<string, string>(); // channelId → workspaceId, chats watched without following
  private presenceWorkspace: string | undefined;

  constructor(private readonly factory: SocketFactory, private readonly handlers: LiveHandlers) {}

  get connected() { return this.socket?.connected ?? false; }

  /** (Re)connects with these credentials; the socket reconnects by itself after network drops. */
  connect(apiUrl: string, token: string) {
    this.disconnect();
    this.connectedOnce = false;
    const s = this.factory(apiUrl, token);
    this.socket = s;
    s.on("connect", () => {
      this.handlers.onStatus?.(true);
      if (this.connectedOnce) this.handlers.onReconnect?.();
      this.connectedOnce = true;
      // Rooms do not survive a reconnect: subscribe again.
      for (const projectId of this.projectIds) s.emit("subscribe", { projectId });
      for (const [channelId, workspaceId] of this.channels) s.emit("channel:subscribe", { workspaceId, channelId });
      if (this.presenceWorkspace) this.subscribePresence(this.presenceWorkspace);
    });
    s.on("disconnect", () => this.handlers.onStatus?.(false));
    s.on("notification", () => this.handlers.onNotification());
    s.on("task", (e) => this.handlers.onTask(e as TaskEvent));
    s.on("timer", () => this.handlers.onTimer?.());
    s.on("message", (e) => this.handlers.onChatMessage?.(e as ChatMessageEvent));
    s.on("channel:read", (e) => this.handlers.onChatRead?.(e as { channelId: string; seq: number }));
    s.on("channels:changed", () => this.handlers.onChannelsChanged?.());
    s.on("typing", (e) => this.handlers.onTyping?.(e as { channelId: string; userId: string }));
    s.on("presence", (e) => this.handlers.onPresence?.(e as { userId: string; online: boolean }));
  }

  /** Follows task changes in exactly these projects: joins the new ones and leaves the ones no longer wanted. */
  watchProjects(ids: string[]) {
    const next = new Set(ids);
    for (const projectId of this.projectIds) if (!next.has(projectId) && this.socket?.connected) this.socket.emit("unsubscribe", { projectId });
    for (const projectId of next) if (!this.projectIds.has(projectId) && this.socket?.connected) this.socket.emit("subscribe", { projectId });
    this.projectIds = next;
  }

  /** Receives a chat the person does not follow (a channel they can see but have not joined) while its tab is open. */
  watchChannel(workspaceId: string, channelId: string) {
    this.channels.set(channelId, workspaceId);
    if (this.socket?.connected) this.socket.emit("channel:subscribe", { workspaceId, channelId });
  }

  unwatchChannel(channelId: string) {
    if (!this.channels.delete(channelId)) return;
    if (this.socket?.connected) this.socket.emit("channel:unsubscribe", { channelId });
  }

  /** Tells the server this person is online in the workspace, and who else is. Returns the others. */
  subscribePresence(workspaceId: string) {
    this.presenceWorkspace = workspaceId;
    const s = this.socket;
    if (!s?.connected) return Promise.resolve<string[]>([]);
    return new Promise<string[]>((resolve) => {
      s.emit("presence:subscribe", { workspaceId }, (res) => {
        const online = (res as { online?: unknown } | undefined)?.online;
        resolve(Array.isArray(online) ? online.filter((x): x is string => typeof x === "string") : []);
      });
    });
  }

  /** "Is typing" for a chat that is open; the server limits how often it passes on. */
  typing(channelId: string) {
    if (this.socket?.connected) this.socket.emit("typing", { channelId });
  }

  disconnect() {
    this.socket?.disconnect();
    this.socket = undefined;
  }
}

/** Calls `fn` once after calls stop for `ms` (bursts of events cause one refresh). */
export function debounce(fn: () => void, ms: number, timers = { set: setTimeout, clear: clearTimeout }) {
  let handle: ReturnType<typeof setTimeout> | undefined;
  return () => {
    if (handle !== undefined) timers.clear(handle);
    handle = timers.set(() => { handle = undefined; fn(); }, ms);
  };
}
