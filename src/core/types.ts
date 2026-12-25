export type LineKind = ' ' | '+' | '-';
export interface DiffLine { kind: LineKind; text: string; old?: number; new?: number }
export interface Hunk { oldStart: number; newStart: number; section: string; lines: DiffLine[] }
export interface ChangedFile { path: string; oldPath: string; status: 'added' | 'modified' | 'deleted' | 'renamed'; hunks: Hunk[] }

/** An id from src/core/catalog.ts. */
export type ProviderName = string;
export interface ModelRef { provider: ProviderName; model: string }
export type Severity = 'low' | 'medium' | 'high' | 'critical';
export const SEVERITIES: readonly Severity[] = ['low', 'medium', 'high', 'critical'];

export interface Usage { input: number; cachedInput: number; cacheWrite: number; output: number }

/** What a finder claims. Nothing in here is trusted until the gate and the verifier pass it. */
export interface Candidate { path: string; line: number | null; endLine: number | null; title: string; body: string; quote: string }
/** A candidate tied to one line that this pull request really added or removed. */
export interface Anchored extends Candidate { line: number; side: 'RIGHT' | 'LEFT'; lineText: string }
export interface Finding {
  path: string; line: number; side: 'RIGHT' | 'LEFT'; severity: Severity;
  title: string; codePath: string; failure: string;
  evidence: { path: string; quote: string };
  fingerprint: string;
}

/** The repository at the pull request's head commit. */
export interface RepoSource { files(): Promise<Map<string, string>>; partial: boolean }

export interface Budget {
  /** Null means the cap would be exceeded: do not make the call. */
  reserve(microUsd: number): Promise<string | null>;
  settle(id: string, microUsd: number): Promise<void>;
  /** The provider may have billed us and we cannot tell. Keep the full reservation as spent. */
  uncertain(id: string): Promise<void>;
}

/** open-code-review: an agent that opens files and searches. pr-agent: one call per part. builtin: our own single call. */
export type EngineName = 'open-code-review' | 'pr-agent' | 'builtin';
export const ENGINES: readonly EngineName[] = ['open-code-review', 'pr-agent', 'builtin'];
export const ENGINE_LABEL: Record<EngineName, string> = { 'open-code-review': 'Open Code Review', 'pr-agent': 'PR-Agent', builtin: 'Built-in' };

export interface ReviewConfig {
  engine: EngineName;
  finder: ModelRef; verifier: ModelRef;
  effort: 'low' | 'medium' | 'high';
  minSeverity: Severity; maxComments: number; maxCandidates: number;
  /** How many times the finder looks, each time for something else. Every pass costs a finder call per part. */
  passes: number;
  /** Open Code Review only: total tokens one review may use, input and output together. */
  agentTokens: number;
  chunkTokens: number; contextTokens: number; maxChunks: number; maxOutputTokens: number;
}
export const DEFAULTS: Omit<ReviewConfig, 'finder' | 'verifier'> = {
  engine: 'pr-agent', effort: 'medium', minSeverity: 'medium', maxComments: 5, maxCandidates: 8, passes: 1, agentTokens: 400_000,
  chunkTokens: 10_000, contextTokens: 8_000, maxChunks: 4, maxOutputTokens: 8_000,
};

export interface ReviewResult {
  findings: Finding[];
  dropped: { reason: string; path: string; line: number | null }[];
  /** Every claim and how it ended. Model text: for the evaluation only, never stored or logged by the Worker. */
  trace: { path: string; line: number | null; text: string; end: string }[];
  reviewedFiles: string[]; skippedFiles: { path: string; reason: string }[];
  /** Anything that stops us from saying "reviewed in full". Codes only, never source text. */
  incomplete: string[];
  usage: Usage; costMicroUsd: number; ms: number; calls: number;
  /** The models that did the work, in order. More than one when a fallback took over. */
  ran: { finder: string[]; verifier: string[] };
  /** How each of the customer's keys did, by its id. */
  keys: Record<string, KeyState>;
}
export type KeyState = 'ok' | 'limit' | 'refused';
