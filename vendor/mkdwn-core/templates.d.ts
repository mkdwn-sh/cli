import { type DocType } from './types.js';
export interface Template {
    type: DocType;
    summary: string;
    wordBudget: number | null;
    markdown: string;
}
export declare function templateFor(type: DocType, title?: string): string;
export declare const TEMPLATES: Template[];
export declare function templateList(): Array<Template & {
    path: string;
}>;
export declare function templateOrThrow(value: string): Template;
