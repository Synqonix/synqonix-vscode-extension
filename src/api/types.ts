/**
 * What the extension reads from the Synqonix API, written by hand. Only the endpoints and fields
 * the extension actually uses are described; anything else a (newer) server adds is ignored.
 * The e2e tests (`npm run test:e2e`) are the contract check against a real server.
 */

export type TaskType = "STORY" | "BUG" | "TASK" | "EPIC" | "SUBTASK";
export type Priority = "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE";
export type StatusCategory = "TODO" | "IN_PROGRESS" | "DONE";
export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

export interface User { id: string; email: string; name: string }

export interface Workspace { id: string; name: string; slug: string; role: WorkspaceRole }

export interface Team { id: string; name: string; memberCount?: number; members?: { userId: string }[] }
export interface Member { userId: string; name: string; email: string; role: WorkspaceRole }

export interface Project { id: string; key: string; name: string; archived: boolean }

export interface Status { id: string; name: string; category: StatusCategory; color: string; position: number }

export interface ProjectDetail extends Project { statuses: Status[] }

export interface TaskStatus { id: string; name: string; category: StatusCategory; color: string }
export interface TaskUser { userId: string; name: string }
export interface TaskLabel { id: string; name: string; color: string }
export interface SprintRef { id: string; name: string; state: "PLANNED" | "ACTIVE" | "COMPLETED" }
export interface NamedRef { id: string; name: string }
export interface TaskRef { id: string; key: string; title: string; type: TaskType; status: TaskStatus }

/** A task as it appears in lists. */
export interface Task {
  id: string;
  key: string;
  number: number;
  projectId: string;
  projectKey: string;
  title: string;
  type: TaskType;
  status: TaskStatus;
  priority: Priority;
  assignees: TaskUser[];
  /** The team the task is assigned to, when the server supports teams. */
  team?: NamedRef | null;
  labels: TaskLabel[];
  sprint: SprintRef | null;
  estimate: number | null;
  timeEstimateMinutes: number | null;
  timeSpentMinutes: number;
  dueDate: string | null;
  startDate?: string | null;
  parentId: string | null;
  subtaskCount: number;
  subtaskDoneCount: number;
  commentCount: number;
  updatedAt: string;
}

export interface ChecklistItem { id: string; text: string; done: boolean }
export interface Checklist { id: string; title: string; items: ChecklistItem[] }

export interface TaskRelation { id: string; kind: string; task: TaskRef }
export interface TaskAttachment { id: string; filename: string; mimeType: string; size: number; uploaderId: string | null; createdAt: string }
export interface ProjectMember { userId: string; name: string; email: string; role: string }

export interface TaskDetail extends Task {
  startDate?: string | null;
  relations?: TaskRelation[];
  attachments?: TaskAttachment[];
  checklists: Checklist[];
  description: string | null;
  acceptanceCriteria: string | null;
  parent: TaskRef | null;
  subtasks: Task[];
  canEdit: boolean;
}

export interface TaskList { items: Task[]; total: number; nextCursor: string | null }

export interface TaskHit { id: string; key: string; title: string; type: TaskType; status: TaskStatus; projectId: string; snippet: string | null }

export interface SearchResults {
  tasks: TaskHit[];
  comments: { id: string; taskKey: string; taskTitle: string; authorName: string | null; snippet: string }[];
  projects: { id: string; key: string; name: string }[];
  channels: { id: string; type: string; name: string | null }[];
  messages: { id: string; channelId: string; channelName: string; authorName: string | null; snippet: string }[];
  people: { userId: string; name: string; email: string }[];
}

export interface Sprint { id: string; name: string; state: "PLANNED" | "ACTIVE" | "COMPLETED"; goal: string | null; startDate: string | null; endDate: string | null }
export interface Backlog {
  sprints: { sprint: Sprint; tasks: Task[] }[];
  backlog: { tasks: Task[]; total: number };
}

export interface BoardColumnData { status: Status & { wipLimit?: number | null }; total: number; tasks: Task[]; hasMore: boolean }
export interface BoardData { projectId: string; columns: BoardColumnData[]; epics: TaskRef[] }
export interface OverviewProject { projectId: string; key: string; name: string; open: number; done: number; overdue: number; createdLast14Days: number; resolvedLast14Days: number }
export interface Overview { projects: OverviewProject[]; totalOpen: number; totalOverdue: number }
export interface SavedView { id: string; name: string }

export interface Counts { total: number; done: number }
export interface Release { id: string; name: string; description: string | null; status: string; startDate: string | null; releaseDate: string | null; releasedAt: string | null; counts: Counts }
export interface Milestone { id: string; name: string; description: string | null; dueDate: string | null; closedAt: string | null; counts: Counts }
export interface ReleaseNotes { sections: { title: string; tasks: { key: string; title: string }[] }[]; unfinished: number }
export interface Velocity { unit: string; sprints: { sprintId: string; number: number; name: string; committedPoints: number; completedPoints: number; completedTasks: number }[]; average: number; recentAverage: number }
export interface CreatedResolved { bucket: string; points: { date: string; created: number; resolved: number }[]; totalCreated: number; totalResolved: number; openNow: number }
export interface WorkloadRow { userId: string | null; name: string; openTasks: number; openPoints: number; overdueTasks: number; doneLast30Days: number }
export interface OverdueTask { key: string; title: string; daysOverdue: number; assignees: string[]; statusName: string }

export interface Burndown { sprint: Sprint; points: { at: string; remainingPoints: number; remainingTasks: number }[]; ideal: { date: string; remaining: number }[] }
export interface CumulativeFlow { statuses: string[]; points: { date: string; total: number; todo: number; inProgress: number; done: number }[] }

export interface EpicProgress { id: string; key: string; title: string; status: string; startDate: string | null; dueDate: string | null; childCount: number; doneCount: number; points: number; donePoints: number; progress: number }

export interface Comment { id: string; authorId: string | null; body: string; edited: boolean; createdAt: string }

export interface Activity {
  id: string;
  actorId: string | null;
  type: string;
  field: string | null;
  from: unknown;
  to: unknown;
  createdAt: string;
}

export interface GithubRepo { id: string; fullName: string; defaultBranch: string }
export interface GithubBranch { id: string; repo: string; name: string; url: string; deleted: boolean }
export interface GithubCommit { sha: string; repo: string; message: string; url: string; authorLogin: string | null; authorName: string | null; committedAt: string }
export interface GithubPullRequest {
  id: string; repo: string; number: number; title: string; state: "OPEN" | "CLOSED" | "MERGED"; draft: boolean; url: string;
  authorLogin: string; headBranch: string; baseBranch: string; reviewState: "COMMENTED" | "APPROVED" | "CHANGES_REQUESTED" | null;
  ci: "PENDING" | "SUCCESS" | "FAILURE" | null;
}
export interface GithubIssue { id: string; repo: string; number: number; title: string; state: "OPEN" | "CLOSED"; url: string }
export interface TaskGithub {
  repos: GithubRepo[];
  suggestedBranch: string;
  branches: GithubBranch[];
  commits: GithubCommit[];
  pullRequests: GithubPullRequest[];
  issues: GithubIssue[];
}

export interface TimeEntry {
  id: string; taskId: string; taskKey: string; taskTitle: string; userId: string; userName: string;
  startedAt: string; endedAt: string | null; minutes: number; running: boolean; note: string | null;
}
export interface Timer { entry: TimeEntry | null }

/** What the sign-in code exchange returns: the token (shown once) and when it expires. */
export interface CreatedToken { id: string; name: string; token: string; expiresAt: string | null }

export type NotificationType =
  | "ASSIGNED" | "MENTIONED" | "COMMENTED" | "STATUS_CHANGED" | "DUE_SOON" | "OVERDUE" | "SPRINT_STARTED" | "SPRINT_COMPLETED"
  | "PR_OPENED" | "PR_MERGED" | "CI_FAILED" | "CHAT_MENTION";
export interface Notification {
  id: string; type: NotificationType; workspaceId: string; projectId: string | null; title: string; body: string | null;
  taskKey: string | null; url: string; read: boolean; surfacedAt: string;
}
export interface NotificationList { items: Notification[] }

export interface LogTime { minutes: number; startedAt?: string; note?: string }

export interface UpdateTask {
  title?: string;
  type?: TaskType;
  description?: string | null;
  acceptanceCriteria?: string | null;
  statusId?: string;
  priority?: Priority;
  assigneeIds?: string[];
  /** Assign to a team; null clears it. */
  teamId?: string | null;
  labelIds?: string[];
  estimate?: number | null;
  timeEstimateMinutes?: number | null;
  startDate?: string | null;
  dueDate?: string | null;
  sprintId?: string | null;
}

export interface CreateTask {
  title: string;
  type?: TaskType;
  priority?: Priority;
  description?: string;
  assigneeIds?: string[];
  labelIds?: string[];
  estimate?: number;
  dueDate?: string;
  /** The parent task, for a sub-task. */
  parentId?: string;
}

// ---------------------------------------------------------------- chat

export type ChannelType = "PUBLIC" | "PRIVATE" | "DIRECT";

export interface Channel {
  id: string;
  type: ChannelType;
  /** Null for direct messages. */
  name: string | null;
  topic: string | null;
  /** Set for the channel every project gets. */
  projectId: string | null;
  archived: boolean;
  memberCount: number;
  isMember: boolean;
  isAdmin: boolean;
  canPost: boolean;
  unreadCount: number;
  mentionCount: number;
  lastSeq: number;
  lastReadSeq: number;
  lastMessageAt: string | null;
  /** The other people of a direct conversation. */
  participants: { userId: string; name: string }[];
}

export interface ChatReaction { emoji: string; count: number; userIds: string[]; reacted: boolean }
export interface ChatAttachment { id: string; filename: string; mimeType: string; size: number }
export interface ChatTaskCard { id: string; key: string; title: string; type: TaskType; status: TaskStatus }

export interface ChatMessage {
  id: string;
  channelId: string;
  /** Position in the channel's stream; the order messages are shown in. */
  seq: number;
  parentId: string | null;
  author: { userId: string; name: string } | null;
  /** Empty when deleted. */
  body: string;
  deleted: boolean;
  edited: boolean;
  createdAt: string;
  editedAt: string | null;
  replyCount: number;
  lastReplyAt: string | null;
  reactions: ChatReaction[];
  attachments: ChatAttachment[];
  taskKeys: string[];
  tasks: ChatTaskCard[];
}

export interface ChatMessageList { messages: ChatMessage[]; hasMore: boolean }

/** What the live connection delivers for a message. */
export interface ChatMessageEvent { type: "created" | "updated" | "deleted" | "reactions"; channelId: string; message: ChatMessage }

export interface UploadTarget { uploadUrl: string; headers: Record<string, string>; uploadToken: string }
