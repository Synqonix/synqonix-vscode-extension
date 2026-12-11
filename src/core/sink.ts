/**
 * Where a view draws itself. A task view talks to a Sink instead of to a VS Code panel, so the same view can sit in
 * its own editor tab, or (later) inside the dashboard, and tests can drive it with a fake.
 */
export interface Sink {
  /** What the page may load from (part of its security policy). */
  readonly cspSource: string;
  /** Replaces the whole page. Used once; later updates are messages, so typing is never lost. */
  setHtml(html: string): void;
  /** Sends a message to the page's script. */
  post(message: unknown): PromiseLike<unknown>;
  setTitle?(title: string): void;
}
