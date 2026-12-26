import { CONTEXT_MODES } from '../core/project-config';
import type { ContextMode, ProjectConfig } from '../core/project-config';
import type { PositionSide } from '../narrative/story-position';

export type { ContextMode } from '../core/project-config';
export type Section = 'world' | 'time' | 'people' | 'other';

export interface ContextSettings {
  /** Layers of relations to follow from the starting entries. */
  depth: number;
  /** Whether the text at the cursor adds entries. Common words can bring in unrelated ones. */
  matchText: boolean;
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
  /** A built-in mode or one of the project. See `findMode` for one that no longer exists. */
  mode: string;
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
  /** Handed over before the author's own instructions. */
  instruction?: string;
}

const DEFAULT_MODE: ContextMode = 'new-character';

export const SECTIONS: readonly Section[] = ['world', 'time', 'people', 'other'];

const MODES: Readonly<Record<ContextMode, ModePreset>> = {
  'new-character': {
    settings: { depth: 1, matchText: true, candidateLimit: 30, backgroundLimit: 8000 },
    coreTypes: ['country'],
  },
  'new-chapter': {
    settings: { depth: 1, matchText: true, candidateLimit: 50, backgroundLimit: 12000 },
    coreTypes: ['country', 'chapter', 'storyline'],
  },
  // Only what the author points at, so that ideas are not narrowed too early.
  'free-ideas': {
    settings: { depth: 0, matchText: true, candidateLimit: 10, backgroundLimit: 4000 },
    coreTypes: [],
  },
};

type ModeConfig = Pick<ProjectConfig, 'contextDepth' | 'contextModes'>;

/**
 * Looks up a mode. A saved task can name one that the author has since removed or renamed, and then
 * works like the default mode until the name exists again.
 */
export function findMode(
  key: string, { contextDepth, contextModes }: ModeConfig,
): ModePreset & { key: string; isMissing: boolean } {
  const custom = contextModes.find((mode) => mode.key === key);
  if (custom) {
    const { depth, maxEntries, maxTokens, priorityTypes, instruction } = custom;
    const { settings } = MODES[DEFAULT_MODE];
    return {
      key,
      isMissing: false,
      settings: {
        ...settings,
        depth: depth ?? settings.depth,
        candidateLimit: maxEntries ?? settings.candidateLimit,
        backgroundLimit: maxTokens ?? settings.backgroundLimit,
      },
      coreTypes: priorityTypes,
      instruction,
    };
  }
  const known = CONTEXT_MODES.find((name) => name === key);
  const name = known ?? DEFAULT_MODE;
  const { settings, coreTypes } = MODES[name];
  return {
    key: name,
    isMissing: !known,
    settings: { ...settings, depth: contextDepth[name] ?? settings.depth },
    coreTypes,
  };
}

export function createTask(mode: string = DEFAULT_MODE): ContextTask {
  return {
    mode, overrides: {}, instruction: '', pinned: [], required: [], excluded: [],
    summarized: [], sectionOrder: [...SECTIONS], attachments: [],
  };
}

/** Uses the settings of another mode, and keeps every choice about this task's content. */
export function switchMode(task: ContextTask, mode: string): ContextTask {
  return { ...task, mode, overrides: {} };
}

/** Choices for this task come before the project's configuration, and that before the mode. */
export function getSettings(task: ContextTask, config: ModeConfig): ContextSettings {
  return { ...findMode(task.mode, config).settings, ...task.overrides };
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
