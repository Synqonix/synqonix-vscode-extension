import { any, array, object, withArray } from "../api/guards";
import type { Channel, ChatMessage, ChatMessageList, UploadTarget } from "../api/types";
import type { Api } from "./api";

const seg = encodeURIComponent;
const ws = (workspaceId: string) => `/api/v1/workspaces/${seg(workspaceId)}`;
const CHANNEL = object("id", "type", "isMember", "unreadCount");
const MESSAGE = object("id", "seq", "body", "channelId");

/** Everything the extension asks of Synqonix chat. */
export class ChatService {
  constructor(private readonly api: Api) {}

  // ---------------------------------------------------------------- channels

  /** Every channel the person can see (joined or joinable) and their direct messages. */
  channels(workspaceId: string) {
    return this.api.get<Channel[]>(`${ws(workspaceId)}/channels`, array(CHANNEL));
  }

  channel(workspaceId: string, channelId: string) {
    return this.api.get<Channel>(`${ws(workspaceId)}/channels/${seg(channelId)}`, CHANNEL);
  }

  join(workspaceId: string, channelId: string) {
    return this.api.post<Channel>(`${ws(workspaceId)}/channels/${seg(channelId)}/join`, CHANNEL);
  }

  leave(workspaceId: string, channelId: string) {
    return this.api.post<undefined>(`${ws(workspaceId)}/channels/${seg(channelId)}/leave`, any);
  }

  create(workspaceId: string, name: string, type: "PUBLIC" | "PRIVATE", topic?: string) {
    return this.api.post<Channel>(`${ws(workspaceId)}/channels`, CHANNEL, { body: { name, type, ...(topic ? { topic } : {}) } });
  }

  direct(workspaceId: string, userIds: string[]) {
    return this.api.post<Channel>(`${ws(workspaceId)}/channels/direct`, CHANNEL, { body: { userIds } });
  }

  markRead(workspaceId: string, channelId: string, seq?: number) {
    return this.api.post<unknown>(`${ws(workspaceId)}/channels/${seg(channelId)}/read`, any, { body: seq === undefined ? {} : { seq } });
  }

  // ---------------------------------------------------------------- messages

  /** Newest messages first from the server's view; returned oldest first. `before` pages back, `after` catches up. */
  messages(workspaceId: string, channelId: string, q: { before?: number; after?: number; limit?: number; threads?: boolean } = {}) {
    return this.api.get<ChatMessageList>(`${ws(workspaceId)}/channels/${seg(channelId)}/messages`, withArray("messages", MESSAGE), { query: { limit: 50, ...q } });
  }

  /** One message as the signed-in person sees it (live events carry no per-person data such as task cards). */
  message(workspaceId: string, channelId: string, messageId: string) {
    return this.api.get<ChatMessage>(`${ws(workspaceId)}/channels/${seg(channelId)}/messages/${seg(messageId)}`, MESSAGE);
  }

  replies(workspaceId: string, channelId: string, messageId: string, after?: number) {
    return this.api.get<ChatMessageList>(`${ws(workspaceId)}/channels/${seg(channelId)}/messages/${seg(messageId)}/replies`, withArray("messages", MESSAGE), { query: { limit: 100, after } });
  }

  post(workspaceId: string, channelId: string, body: string, opts: { parentId?: string; attachmentIds?: string[] } = {}) {
    return this.api.post<ChatMessage>(`${ws(workspaceId)}/channels/${seg(channelId)}/messages`, MESSAGE, { body: { body, ...opts } });
  }

  edit(workspaceId: string, channelId: string, messageId: string, body: string) {
    return this.api.patch<ChatMessage>(`${ws(workspaceId)}/channels/${seg(channelId)}/messages/${seg(messageId)}`, MESSAGE, { body: { body } });
  }

  remove(workspaceId: string, channelId: string, messageId: string) {
    return this.api.del(`${ws(workspaceId)}/channels/${seg(channelId)}/messages/${seg(messageId)}`);
  }

  react(workspaceId: string, channelId: string, messageId: string, emoji: string, on: boolean) {
    const path = `${ws(workspaceId)}/channels/${seg(channelId)}/messages/${seg(messageId)}/reactions/${seg(emoji)}`;
    return on ? this.api.put<unknown>(path, any) : this.api.del(path);
  }

  // ---------------------------------------------------------------- tasks

  /** Creates a task from a message; the message then shows its card. */
  createTask(workspaceId: string, channelId: string, messageId: string, projectId: string, title?: string) {
    return this.api.post<ChatMessage>(`${ws(workspaceId)}/channels/${seg(channelId)}/messages/${seg(messageId)}/create-task`, MESSAGE, { body: { projectId, ...(title ? { title } : {}) } });
  }

  linkTask(workspaceId: string, channelId: string, messageId: string, taskRef: string) {
    return this.api.post<ChatMessage>(`${ws(workspaceId)}/channels/${seg(channelId)}/messages/${seg(messageId)}/tasks`, MESSAGE, { body: { taskRef } });
  }

  // ---------------------------------------------------------------- files

  uploadTarget(workspaceId: string, channelId: string, file: { filename: string; size: number; mimeType?: string }) {
    return this.api.post<UploadTarget>(`${ws(workspaceId)}/channels/${seg(channelId)}/attachments/upload-url`, object("uploadUrl", "uploadToken"), { body: file });
  }

  confirmUpload(workspaceId: string, channelId: string, uploadToken: string) {
    return this.api.post<{ id: string; filename: string }>(`${ws(workspaceId)}/channels/${seg(channelId)}/attachments`, object("id"), { body: { uploadToken } });
  }

  async downloadUrl(workspaceId: string, channelId: string, attachmentId: string): Promise<string> {
    return (await this.api.get<{ url: string }>(`${ws(workspaceId)}/channels/${seg(channelId)}/attachments/${seg(attachmentId)}/download-url`, object("url"))).url;
  }
}
