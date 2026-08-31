import { type Analysis } from './analyze.js';
import { type DocType, type ReadPath, type Warning } from './types.js';
export interface LintOptions {
    docType: DocType;
    readPaths?: ReadPath[];
    trustedHosts?: string[];
}
export interface LintResult {
    warnings: Warning[];
    errors: Warning[];
    ok: boolean;
}
export declare function lint(src: string, a: Analysis, opts: LintOptions): LintResult;
