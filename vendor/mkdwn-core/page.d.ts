import type { DocMeta } from './types.js';
export interface PageInput {
    meta: DocMeta;
    bodyHtml: string;
    assetBase: string;
    url: string;
    mdUrl: string;
    jsonUrl: string;
    siteName?: string;
    description?: string;
    indexable?: boolean;
    generatedAt?: number;
    via?: 'owner' | 'link';
    appBase?: string;
}
export interface DocumentAsset {
    key?: string;
    prefix?: string;
    atPublish?: boolean;
}
export declare const DOCUMENT_ASSETS: readonly DocumentAsset[];
export declare function assetContentType(key: string): string;
export declare const ASSET_CACHE_CONTROL = "public, max-age=300, s-maxage=86400";
export declare function pageSecurityHeaders(indexable?: boolean): Record<string, string>;
export declare function framingHeaders(): Record<string, string>;
export declare function withFraming(headers: Record<string, string>): Record<string, string>;
export declare function chromeSecurityHeaders(): Record<string, string>;
export declare const BODY_START = "<!--mkdwn-body-start-->";
export declare const BODY_END = "<!--mkdwn-body-end-->";
export declare function sliceRenderedBody(page: string): string | null;
export declare function renderPage(input: PageInput): string;
export declare const LOGO = "<a class=\"logo\" href=\"/\"><svg width=\"18\" height=\"18\" viewBox=\"0 0 24 24\" fill=\"none\" aria-hidden=\"true\"><path d=\"M5 9l7 6 7-6\" stroke=\"var(--accent)\" stroke-width=\"3\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/><path d=\"M5 20h14\" stroke=\"currentColor\" stroke-width=\"3\" stroke-linecap=\"round\"/></svg>mkdwn<span class=\"tld\">.sh</span></a>";
export interface ShellInput {
    title: string;
    body: string;
    assetBase?: string;
    current?: 'docs' | 'tokens' | 'activate' | 'landing';
    user?: {
        login: string;
    } | null;
    auth?: {
        signIn?: string;
        signUp?: string;
    };
    url?: string;
    description?: string;
}
export declare function chromeShell(input: ShellInput): string;
export declare function embedMeta(value: unknown): string;
export declare function humanDuration(seconds: number): string;
