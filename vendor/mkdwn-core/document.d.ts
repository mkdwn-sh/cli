import type { MarkdownIt } from 'markdown-it';
import { type Analysis } from './analyze.js';
import { type PathValidation } from './readpaths.js';
import { type BodyResult } from './render.js';
import { type LintResult } from './lint.js';
import { type DocMeta, type DocStats, type DocType, type TocEntry, type Visibility, type Warning } from './types.js';
export interface PrepareOptions {
    docType?: DocType;
    title?: string;
    status?: string;
    visibility?: Visibility;
    slug?: string;
    readPaths?: unknown;
    now?: number;
    trustedHosts?: string[];
    md?: MarkdownIt;
}
export interface Prepared {
    ok: boolean;
    markdown: string;
    normalization: string[];
    analysis: Analysis;
    stats: DocStats;
    toc: TocEntry[];
    title: string;
    docType: DocType;
    visibility: Visibility;
    status?: string;
    slug?: string;
    indexable: boolean;
    body: BodyResult;
    lint: LintResult;
    paths: PathValidation;
    frontmatterWarnings: string[];
    errors: Warning[];
    bytes: number;
    oversized: boolean;
    sha256: string;
    search: {
        title: string;
        headings: string;
        excerpt: string;
        docType: string;
        tags: string;
    };
}
export declare function normalizeSource(src: string): {
    text: string;
    changes: string[];
};
export declare function docTypeOf(value: unknown, fallback?: DocType): DocType;
export declare function visibilityOf(value: unknown, fallback?: Visibility): Visibility;
export declare function expiryFor(createdAt: number, changedAt: number, limits?: {
    retentionDays: number;
    maxLifetimeDays: number;
}): number;
export declare function prepareDocument(source: string, opts?: PrepareOptions): Promise<Prepared>;
export interface MetaInput {
    doc: {
        id: string;
        v: number;
        title: string;
        doc_type: DocType;
        status?: string | null;
        visibility: Visibility;
        created_at: number;
        updated_at: number;
        expires_at: number;
    };
    author: DocMeta['author'];
    stats: DocStats;
    toc: TocEntry[];
    readPaths: DocMeta['read_paths'];
    versions: DocMeta['versions'];
    warnings: Warning[];
    base: {
        url: string;
        md: string;
        json: string;
    };
    tldr?: string;
    indexable?: boolean;
}
export declare function buildDocMeta(input: MetaInput): DocMeta;
export declare function sharedParser(): MarkdownIt;
