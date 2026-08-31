export interface SanitizeOptions {
    svgProfile?: boolean;
    allowDataAttributes?: boolean;
}
export interface DroppedItem {
    kind: 'element' | 'attribute' | 'url' | 'text';
    name: string;
    count: number;
}
export interface SanitizeResult {
    html: string;
    dropped: DroppedItem[];
    changed: boolean;
}
export declare function sanitize(input: string, options?: SanitizeOptions): SanitizeResult;
export declare function safeUrl(raw: string): string | null;
export declare function escapeText(s: string): string;
export declare function escapeAttr(s: string): string;
