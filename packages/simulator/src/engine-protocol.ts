import type { PlaybackFrame } from "@dln/notation";

export type EnginePhase = "idle" | "starting" | "ready" | "error";

export type EngineLogLevel = "info" | "success" | "error";

export type EnginePromptKind =
  | "action"
  | "zone"
  | "position"
  | "yes-no"
  | "option"
  | "cards"
  | "chain"
  | "phase";

export interface EnginePromptOption {
  id: string;
  label: string;
  detail: string | null;
}

export interface EngineActionPrompt {
  id: string;
  title: string;
  detail: string;
  kind: EnginePromptKind;
  cardCode: number | null;
  options: EnginePromptOption[];
}

export interface AuthoritativeCard {
  code: number;
  name: string;
  controller: number;
  owner: number;
  location: number;
  sequence: number;
  position: number;
  faceUp: boolean;
  isPublic: boolean;
  type: number;
  level: number;
  rank: number;
  attack: number;
  defense: number;
}

export interface AuthoritativePlayerState {
  lifePoints: number;
  deckCount: number;
  hand: AuthoritativeCard[];
  monsterZones: Array<AuthoritativeCard | null>;
  spellTrapZones: Array<AuthoritativeCard | null>;
  graveyard: AuthoritativeCard[];
  banished: AuthoritativeCard[];
  extraDeck: AuthoritativeCard[];
}

export interface AuthoritativeChainLink {
  index: number;
  cardCode: number;
  cardName: string;
  controller: number;
  location: number;
  sequence: number;
  description: string;
}

export interface AuthoritativeDuelState {
  turnCount: number;
  turnPlayer: number;
  phase: number;
  phaseName: string;
  players: [AuthoritativePlayerState, AuthoritativePlayerState];
  chain: AuthoritativeChainLink[];
}

export interface EngineSnapshot {
  phase: EnginePhase;
  statusMessage: string;
  engineVersion: number | null;
  stepValue: number;
  board: PlaybackFrame | null;
  duel: AuthoritativeDuelState | null;
  prompt: EngineActionPrompt | null;
}

export type EngineCommand =
  | { type: "initialize" }
  | { type: "process-step"; state: number }
  | { type: "perform-action"; promptId: string; optionId: string }
  | { type: "reset" };

export type EngineEvent =
  | { type: "status"; phase: EnginePhase; message: string }
  | { type: "log"; level: EngineLogLevel; message: string; detail: string | null }
  | { type: "initialized"; engineVersion: number }
  | { type: "board-updated"; frameKey: string }
  | { type: "step-result"; previous: number; next: number };

export interface EngineWorkerRequest {
  requestId: number;
  command: EngineCommand;
}

export type EngineWorkerResponse =
  | {
      requestId: number;
      ok: true;
      snapshot: EngineSnapshot;
      events: EngineEvent[];
    }
  | {
      requestId: number;
      ok: false;
      snapshot: EngineSnapshot;
      events: EngineEvent[];
      error: string;
    };

export const INITIAL_ENGINE_SNAPSHOT: EngineSnapshot = {
  phase: "idle",
  statusMessage: "Waiting to initialize",
  engineVersion: null,
  stepValue: 0,
  board: null,
  duel: null,
  prompt: null,
};
