import type { Block } from './analyze.js';
export type DiffOpKind = 'equal' | 'insert' | 'delete' | 'replace';
export interface DiffOp {
    kind: DiffOpKind;
    from?: number;
    to: number;
    anchor?: string;
    before?: string;
    after?: string;
    inline?: string;
    similarity?: number;
}
export interface BlockDiff {
    from: number;
    to: number;
    ops: DiffOp[];
    stats: {
        added: number;
        removed: number;
        changed: number;
        unchanged: number;
    };
    approximate: boolean;
}
export declare function similarity(a: string, b: string): number;
export declare function diffBlocks(before: Block[], after: Block[], versions: {
    from: number;
    to: number;
}): BlockDiff;
export declare function unifiedDiff(before: string, after: string, labels?: {
    from?: string;
    to?: string;
    context?: number;
}): string;
