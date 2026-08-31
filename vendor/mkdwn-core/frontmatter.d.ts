export interface Frontmatter {
    data: Record<string, unknown>;
    body: string;
    startLine: number;
    bodyStartLine: number;
    warnings: string[];
}
export declare function parseScalar(raw: string): unknown;
export declare function parseFrontmatter(source: string): Frontmatter | null;
export declare function frontmatterString(data: Record<string, unknown>, key: string): string | undefined;
export declare function frontmatterList(data: Record<string, unknown>, key: string): string[] | undefined;
export declare function frontmatterBoolean(data: Record<string, unknown>, key: string): boolean | undefined;
