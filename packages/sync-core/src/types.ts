export type TaskStatus = 'open' | 'in_progress' | 'done';

/** A task exactly as the server last confirmed it. */
export interface Task {
  id: string;
  title: string;
  location: string;
  priority: 'low' | 'normal' | 'high';
  status: TaskStatus;
  assigneeId: string | null;
  assigneeName: string | null;
  note: string;
  /** Bumped only when the note changes; used to detect concurrent note edits. */
  noteVersion: number;
  photoCount: number;
  /** Per-site change number. Strictly increasing, assigned in commit order. */
  seq: number;
}

export type OpBody =
  | { kind: 'claim' }
  | { kind: 'set_status'; status: Exclude<TaskStatus, 'open'> }
  | { kind: 'edit_note'; text: string; baseNoteVersion: number }
  | { kind: 'add_photo'; photoId: string; sha256: string };

export type Op = { opId: string; taskId: string } & OpBody;

export type OpOutcome =
  /** The operation took effect. */
  | 'applied'
  /** Kept on the server, but someone else changed the same field first. */
  | 'conflict'
  /** A business rule refused it. The user is told; nothing is dropped silently. */
  | 'rejected';

export interface OpResult {
  opId: string;
  outcome: OpOutcome;
  reason?: string;
  task: Task | null;
}

export interface PullPage {
  tasks: Task[];
  cursor: number;
  hasMore: boolean;
}

/** An operation the server did not simply apply, kept until the user dismisses it. */
export interface Issue {
  opId: string;
  taskId: string;
  outcome: 'conflict' | 'rejected';
  reason: string;
  body: OpBody;
}

export interface TaskView extends Task {
  /** Number of local operations not yet confirmed by the server. */
  pending: number;
}
