import type { MarkdownIt } from 'markdown-it';
import { type Analysis } from './analyze.js';
import { type DroppedItem } from './sanitize.js';
export interface BodyResult {
    html: string;
    dropped: DroppedItem[];
}
export declare function renderBody(md: MarkdownIt, analysis: Analysis): BodyResult;
export declare function excerpt(analysis: Analysis, maxWords?: number): string;
export declare function headingText(analysis: Analysis): string;
