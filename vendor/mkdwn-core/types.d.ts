export type DocType = 'proposal' | 'design-doc' | 'spec' | 'audit' | 'research' | 'note';
export type Visibility = 'private' | 'unlisted' | 'public';
export type Severity = 'error' | 'warn';
export declare const VISIBILITIES: readonly Visibility[];
export declare const DOC_TYPES: readonly DocType[];
export interface DocTypeSpec {
    type: DocType;
    wordBudget: number | null;
    requiredSections: string[];
    summary: string;
}
export declare const DOC_TYPE_SPECS: Record<DocType, DocTypeSpec>;
export declare const READING: {
    readonly reviewWpm: 140;
    readonly passiveWpm: 238;
    readonly skimCoverage: 0.35;
    readonly skimWpm: 300;
    readonly codeLineSec: 3;
    readonly tableRowSec: 1.5;
    readonly diagramSec: 20;
    readonly headingSec: 4;
    readonly skimHeadingSec: 6;
};
export declare const LIMITS: {
    readonly maxDocBytes: number;
    readonly maxDocsPerUser: 200;
    readonly maxBytesPerUser: number;
    readonly retentionDays: 7;
    readonly maxLifetimeDays: 30;
    readonly maxVersions: 20;
    readonly maxReadPaths: 3;
    readonly readPathSuggestedAboveWords: 900;
    readonly readPathTolerance: 0.35;
    readonly readPathMaxSkippedShare: 0.7;
};
export declare const SCOPES: readonly [
    "docs:write",
    "docs:read",
    "docs:manage"
];
export type Scope = (typeof SCOPES)[number];
export declare const USER_CODE_ALPHABET = "23456789FGHJKMNPQRSTVWXYZ";
export declare const DOC_ID_ALPHABET = "23456789bcdfghjklmnpqrstvwxz";
export interface Ok<T> {
    ok: true;
    data: T;
    error: null;
    warnings: Warning[];
    meta: {
        version: 1;
        server: string;
    };
}
export interface Err {
    ok: false;
    data: null;
    error: Problem;
    warnings: Warning[];
    meta: {
        version: 1;
        server: string;
    };
}
export interface Problem {
    type: string;
    title: string;
    status: number;
    detail?: string;
    instance?: string;
    code: string;
    hint?: string;
    docs?: string;
    retry_after?: number;
    errors?: Warning[];
}
export interface Warning {
    code: string;
    severity: Severity;
    message: string;
    hint?: string;
    line?: number;
    found?: number;
    expected?: number;
}
export interface TocEntry {
    anchor: string;
    title: string;
    level: number;
    estimate_min: number;
    words: number;
    line: number;
}
export interface DocStats {
    words: number;
    headings: number;
    code_lines: number;
    table_rows: number;
    diagrams: number;
    links: number;
    bare_urls: number;
    external_hosts: string[];
    chars: number;
    bytes: number;
    read_min: number;
    skim_min: number;
    style_words: number;
    style_flags: number;
    style_flags_per_100w: number;
    style_flags_by_rule: Record<string, number>;
}
export interface ReadPath {
    minutes: number;
    kind: 'fast' | 'standard' | 'deep';
    audience?: string;
    answers?: string[];
    prereqs?: string[];
    sections: Array<{
        anchor: string;
        action: 'read' | 'skim' | 'skip';
        why?: string;
        estimate_min?: number;
    }>;
}
export interface ReadPathResolved extends Omit<ReadPath, 'sections'> {
    sections: Array<{
        anchor: string;
        title: string;
        action: 'read' | 'skim' | 'skip';
        why?: string;
        estimate_min: number;
    }>;
    estimated_min: number;
    computed_min: number;
}
export interface DocMeta {
    id: string;
    v: number;
    title: string;
    doc_type: DocType;
    status?: string;
    visibility: Visibility;
    author: {
        login: string;
        avatar_url?: string;
    };
    created_at: number;
    updated_at: number;
    expires_at: number;
    stats: DocStats;
    toc: TocEntry[];
    read_paths: ReadPathResolved[];
    versions: Array<{
        v: number;
        created_at: number;
        words: number;
        summary?: string | null;
    }>;
    warnings: Warning[];
    tldr?: string;
    indexable: boolean;
    links: {
        self: string;
        md: string;
        json: string;
        diff?: string;
    };
    flags?: string[];
}
