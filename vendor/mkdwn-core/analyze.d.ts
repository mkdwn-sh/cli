import type { MarkdownIt, Token } from 'markdown-it';
import { type StyleReport } from './ste.js';
import { type DocStats, type TocEntry } from './types.js';
export type { Token };
export interface Paragraph {
    text: string;
    line: number;
}
export interface Sentence {
    text: string;
    words: number;
    line: number;
    list?: 'ordered' | 'bullet';
    quote?: boolean;
    raw?: string;
    container?: string;
}
export interface HeadingInfo {
    level: number;
    title: string;
    anchor: string;
    line: number;
}
export interface Block {
    kind: 'heading' | 'paragraph' | 'list' | 'quote' | 'code' | 'table' | 'thematic' | 'math' | 'html';
    text: string;
    anchor?: string;
    line: number;
}
export interface Section {
    anchor: string;
    title: string;
    level: number;
    line: number;
    words: number;
    codeLines: number;
    tableRows: number;
    diagrams: number;
    estimateMin: number;
}
export interface Analysis {
    tokens: Token[];
    title: string | null;
    titleLine: number | null;
    tldr: {
        text: string;
        line: number;
    } | null;
    stats: DocStats;
    toc: TocEntry[];
    sections: Section[];
    blocks: Block[];
    paragraphs: Paragraph[];
    sentences: Sentence[];
    style: StyleReport;
    headings: HeadingInfo[];
    anchors: Set<string>;
    rawHtmlLines: number[];
    calloutMarkerLines: number[];
    templateComments: number[];
    counts: {
        images: number;
        rawHtml: number;
        codeFences: number;
        mermaid: number;
        footnotes: number;
        taskItems: number;
        taskItemsUnchecked: number;
    };
    externalHosts: string[];
    lineAt: (tokenIndex: number) => number;
}
export declare function countWords(text: string): number;
export declare function splitSentences(text: string, line: number, raw?: string): Sentence[];
export declare function analyze(md: MarkdownIt, src: string): Analysis;
