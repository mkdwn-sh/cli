import type { DocType, Severity } from './types.js';
export interface RuleSpec {
    code: string;
    severity: Severity;
    message: string;
    why: string;
    fix: string;
    types?: DocType[];
    before?: string;
    after?: string;
    ste?: string;
}
export declare const RULES: RuleSpec[];
export declare const RULES_BY_CODE: Record<string, RuleSpec>;
export declare const HEDGE_PHRASES: string[];
export declare const CREDENTIAL_TERMS: string[];
export declare const IMPERSONATION_TERMS: string[];
export declare const PERMANENCE_TERMS: string[];
