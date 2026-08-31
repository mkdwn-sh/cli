import type { Sentence } from './analyze.js';
export interface SteFinding {
    code: string;
    line: number;
    found: number;
    expected: number;
    match: string;
    excerpt: string;
}
export interface StyleReport {
    words: number;
    flags: number;
    per100w: number;
    byRule: Record<string, number>;
    findings: SteFinding[];
    procedural: number;
}
export declare function countWordsSTE(text: string): number;
export declare function styleSource(s: Sentence): string;
export declare function styleWords(s: Sentence): number;
export interface StyleCheck {
    code: string;
    cite: string;
    hit: (s: Prepared) => string | null;
}
export declare const STE_CHECKS: readonly StyleCheck[];
export declare function budget(s: Sentence): 20 | 25;
interface Prepared extends Sentence {
    prose: string;
    steWords: number;
}
export declare function scoreStyle(sentences: Sentence[]): StyleReport;
export {};
