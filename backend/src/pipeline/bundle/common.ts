import type { RepoAnalysis } from '../repo-analyzer';

export type Provider = 'aws' | 'gcp' | 'azure' | 'kubernetes';

export interface BundleTarget {
    projectName: string;
    provider: Provider;
    region: string;
    environment: string;
    /** names of the app's variables, which a build step may read */
    variables?: string[];
}

export interface BundleFile {
    path: string;
    content: string;
    language: 'dockerfile' | 'hcl' | 'yaml' | 'text';
    /** `repository` files are the user's own (an existing Dockerfile); everything else was generated here */
    origin: 'generated' | 'repository';
}

export interface BundleContext {
    analysis: RepoAnalysis;
    target: BundleTarget;
    /** lowercase, starts with a letter, at most 20 characters */
    slug: string;
    /** prod | stg | dev | first four letters */
    envShort: string;
    /** `${slug}-${envShort}`, at most 25 characters */
    name: string;
    port: number;
    hasPostgres: boolean;
}

export const DEFAULT_REGIONS: Record<Provider, string> = {
    aws: 'us-east-1',
    gcp: 'europe-west1',
    azure: 'westeurope',
    kubernetes: 'default',
};

export function toSlug(projectName: string): string {
    let s = (projectName || '')
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
    if (!/^[a-z]/.test(s)) s = `app-${s}`.replace(/-$/, '');
    return s.slice(0, 20).replace(/-$/, '') || 'app';
}

export function envShort(environment: string): string {
    const e = (environment || 'production').toLowerCase();
    if (e === 'production') return 'prod';
    if (e === 'staging') return 'stg';
    if (e === 'development') return 'dev';
    return e.replace(/[^a-z0-9]/g, '').slice(0, 4) || 'env';
}

/** Accepts the region forms the API has received over time: `europe-west1`, `gcp:europe-west1`, `gcp-europe-west1`. */
export function resolveTarget(rawRegion: string | undefined, explicitProvider?: string): { provider: Provider; region: string } {
    let raw = (rawRegion || '').trim();
    let provider: Provider | null = null;
    const pick = (p?: string): Provider | null => {
        const v = (p || '').toLowerCase();
        if (v === 'aws') return 'aws';
        if (v === 'gcp' || v === 'google') return 'gcp';
        if (v === 'azure' || v === 'az') return 'azure';
        if (v === 'k8s' || v === 'kubernetes') return 'kubernetes';
        return null;
    };
    const prefixed = /^(aws|gcp|google|azure|az|k8s|kubernetes)[:-](.*)$/i.exec(raw);
    if (prefixed) {
        provider = pick(prefixed[1]);
        raw = prefixed[2];
    }
    provider = pick(explicitProvider) ?? provider;
    if (!provider) {
        if (/^[a-z]{2}-[a-z]+-\d$/.test(raw)) provider = 'aws';
        else if (/^[a-z]+-[a-z]+\d$/.test(raw)) provider = 'gcp';
        // Azure names have no dashes and carry a compass word: eastus, westeurope, uksouth, centralus2
        else if (/^[a-z][a-z0-9]{3,29}$/.test(raw) && /east|west|north|south|central/.test(raw)) provider = 'azure';
        else provider = 'aws';
    }
    const valid: Record<Provider, RegExp> = {
        aws: /^[a-z]{2}(-[a-z]+)+-\d$/,
        gcp: /^[a-z]+-[a-z]+\d$/,
        azure: /^[a-z0-9]{4,30}$/,
        kubernetes: /^[a-z0-9-]{1,40}$/,
    };
    const region = valid[provider].test(raw) ? raw : DEFAULT_REGIONS[provider];
    return { provider, region };
}

export function makeContext(analysis: RepoAnalysis, target: BundleTarget): BundleContext {
    const slug = toSlug(target.projectName || analysis.repo.split('/').pop() || 'app');
    const short = envShort(target.environment);
    return {
        analysis,
        target,
        slug,
        envShort: short,
        name: `${slug}-${short}`,
        port: analysis.port,
        hasPostgres: analysis.databases.includes('postgresql'),
    };
}

/** HCL string literal */
export const q = (s: string) => JSON.stringify(s);

/** Joins template lines, dropping `null` entries so optional blocks can be written inline. */
export const lines = (...parts: Array<string | null | false | undefined>) => parts.filter((p) => p !== null && p !== false && p !== undefined).join('\n');
