import type { Analysis } from './analyze.js';
import { type ReadPath, type ReadPathResolved, type Warning } from './types.js';
export interface PathValidation {
    ok: boolean;
    paths: ReadPathResolved[];
    errors: Warning[];
    warnings: Warning[];
    suggested: ReadPath[];
}
export declare function coerceReadPaths(input: unknown): {
    paths: ReadPath[];
} | {
    error: string;
};
export declare function validateReadPaths(a: Analysis, paths: ReadPath[]): PathValidation;
export declare function requiredAnchors(a: Pick<Analysis, 'sections'>): string[];
export declare function suggestReadPaths(a: Pick<Analysis, 'sections'>): ReadPath[];
