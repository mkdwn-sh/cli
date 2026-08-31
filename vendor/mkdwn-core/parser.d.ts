import MarkdownIt from 'markdown-it';
import type { Token } from 'markdown-it';
export interface ParserOptions {
    trustedHosts?: string[];
    sourceLines?: boolean;
}
export declare function sanitizeDiagramSource(source: string): {
    code: string;
    type: string | null;
    warnings: string[];
};
export type Parser = MarkdownIt;
export declare function createParser(options?: ParserOptions): MarkdownIt;
export declare function inlineText(tokens: Token[] | undefined, keepCode?: boolean): string;
