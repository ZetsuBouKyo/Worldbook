import type { PositionSide } from '../narrative/story-position';

export type ContextMode = 'new-character' | 'new-chapter' | 'free-ideas';
export type Section = 'world' | 'time' | 'people' | 'other';

export interface ContextSettings {
  /** Layers of declared relations to follow from the starting entries. */
  depth: 0 | 1;
  /** Most entries to consider, not counting those the author chose. */
  candidateLimit: number;
  /** Most tokens of background text. */
  backgroundLimit: number;
}

/** Room in the receiving model. Without it, only the background limit applies. */
export interface ModelCapacity {
  total: number;
  /** System text, conversation, reply and safety margin, counted once. */
  reserved: number;
}

export interface CreativeLimits {
  /** What may be developed freely. */
  free: string;
  /** What may only be proposed. */
  propose: string;
  /** What must stay as it is. */
  keep: string;
}

/** The author's choices for one writing task. Entries are named by permanent ID. */
export interface ContextTask {
  mode: ContextMode;
  /** Only the settings changed for this task. */
  overrides: Partial<ContextSettings>;
  instruction: string;
  limits?: CreativeLimits;
  position?: string;
  /** During the position unless the author chose otherwise. */
  positionSide?: PositionSide;
  viewpoint?: string;
  pinned: string[];
  required: string[];
  excluded: string[];
  /** Entries for which the author asked for the summary instead of the full text. */
  summarized: string[];
  sectionOrder: Section[];
  capacity?: ModelCapacity;
  /** Images chosen one by one, relative to the project root. */
  attachments: string[];
}

interface ModePreset {
  settings: ContextSettings;
  /** Entry types that are core background for this mode. */
  coreTypes: readonly string[];
}

export const SECTIONS: readonly Section[] = ['world', 'time', 'people', 'other'];

export const MODES: Readonly<Record<ContextMode, ModePreset>> = {
  'new-character': {
    settings: { depth: 1, candidateLimit: 30, backgroundLimit: 8000 },
    coreTypes: ['country'],
  },
  'new-chapter': {
    settings: { depth: 1, candidateLimit: 50, backgroundLimit: 12000 },
    coreTypes: ['country', 'chapter', 'storyline'],
  },
  // Only what the author points at, so that ideas are not narrowed too early.
  'free-ideas': {
    settings: { depth: 0, candidateLimit: 10, backgroundLimit: 4000 },
    coreTypes: [],
  },
};

export function createTask(mode: ContextMode = 'new-character'): ContextTask {
  return {
    mode, overrides: {}, instruction: '', pinned: [], required: [], excluded: [],
    summarized: [], sectionOrder: [...SECTIONS], attachments: [],
  };
}

/** Uses the settings of another mode, and keeps every choice about this task's content. */
export function switchMode(task: ContextTask, mode: ContextMode): ContextTask {
  return { ...task, mode, overrides: {} };
}

export function getSettings(task: ContextTask): ContextSettings {
  return { ...MODES[task.mode].settings, ...task.overrides };
}

export type EntryChoice = 'pinned' | 'required' | 'excluded';

/** Sets one choice for an entry and clears the others, which would contradict it. */
export function chooseEntry(task: ContextTask, id: string, choice?: EntryChoice): ContextTask {
  const without = (ids: string[]) => ids.filter((item) => item !== id);
  const next = {
    ...task,
    pinned: without(task.pinned),
    required: without(task.required),
    excluded: without(task.excluded),
  };
  return choice ? { ...next, [choice]: [...next[choice], id] } : next;
}
