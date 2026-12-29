import type { RepoAnalysis } from '../repo-analyzer';
import { awsFiles } from './aws';
import { azureFiles } from './azure';
import { BundleFile, BundleTarget, makeContext } from './common';
import { DOCKERIGNORE, planDockerfile } from './dockerfile';
import { gcpFiles } from './gcp';
import { kubernetesFiles } from './kubernetes';
import { workflowFile } from './workflow';

export * from './common';
export { planDockerfile } from './dockerfile';

export interface Bundle {
    files: BundleFile[];
    dockerfile: { origin: 'generated' | 'repository' | 'missing'; reason?: string };
    /** directory holding the OpenTofu files, or null for the Kubernetes target */
    infraDir: string | null;
    /** key of the AWS state in the customer's bucket, the same one the generated workflow uses */
    stateKey?: string;
    /** registry image the generated CI publishes (without tag) */
    image: string;
    notes: string[];
}

/**
 * Generates the deployable bundle for one deployment: Dockerfile (only when the repository has none),
 * .dockerignore, infrastructure code for the target, Kubernetes manifests for the Kubernetes target, and a CI workflow.
 * The result is stored with the deployment; scans, plans, apply, the pull request and the UI all read these files.
 */
export function generateBundle(analysis: RepoAnalysis, target: BundleTarget): Bundle {
    const c = makeContext(analysis, target);
    const files: BundleFile[] = [];
    const notes: string[] = [];

    const df = planDockerfile(analysis, c.port, target.variables);
    if (df.origin === 'repository') files.push({ path: 'Dockerfile', content: df.content, language: 'dockerfile', origin: 'repository' });
    if (df.origin === 'generated') files.push({ path: 'Dockerfile', content: df.content, language: 'dockerfile', origin: 'generated' });
    if (df.origin === 'missing') notes.push(df.reason);
    if (!analysis.hasDockerignore && df.origin !== 'missing')
        files.push({ path: '.dockerignore', content: DOCKERIGNORE, language: 'text', origin: 'generated' });
    // Docker reads this one in place of the repository's .dockerignore, which stays as it is for whatever else uses it
    if (analysis.dockerignoreAll && df.origin === 'generated')
        files.push({ path: 'Dockerfile.dockerignore', content: DOCKERIGNORE, language: 'text', origin: 'generated' });

    // a service of a monorepo gets an image of its own under the repository's name
    const image = `ghcr.io/${analysis.repo.toLowerCase()}${analysis.directory ? `/${c.slug}` : ''}`;
    if (analysis.directory)
        notes.push(`Built from the folder ${analysis.directory}. A pull request puts these files in that folder, and the workflow in .github/workflows.`);
    switch (target.provider) {
        case 'aws':
            files.push(...awsFiles(c));
            break;
        case 'gcp':
            files.push(...gcpFiles(c));
            break;
        case 'azure':
            files.push(...azureFiles(c));
            break;
        case 'kubernetes':
            files.push(...kubernetesFiles(c, image));
            break;
    }
    files.push(workflowFile(c, image));

    const other = analysis.databases.filter((d) => d !== 'postgresql');
    if (other.length) notes.push(`Detected ${other.join(', ')}; the bundle does not provision ${other.length > 1 ? 'these' : 'this'} yet.`);
    if (analysis.envKeys.length)
        notes.push(
            `The app reads ${analysis.envKeys.length} environment variable(s) from .env.example (${analysis.envKeys.slice(0, 6).join(', ')}${analysis.envKeys.length > 6 ? ', ...' : ''}); give them values under Variables for the release Orbitron runs, and in your own environment for the rest.`,
        );

    return {
        files,
        dockerfile: df.origin === 'missing' ? { origin: 'missing', reason: df.reason } : { origin: df.origin },
        infraDir: target.provider === 'kubernetes' ? null : 'infra',
        ...(target.provider === 'aws' ? { stateKey: `${c.name}.tfstate` } : {}),
        image,
        notes,
    };
}

/** The OpenTofu files of a bundle with the directory stripped, as runner jobs expect them. `backend.tf` is left out: jobs keep state themselves. */
export function infraFilesForJobs(bundle: { files: BundleFile[]; infraDir: string | null }): Array<{ name: string; content: string }> {
    if (!bundle.infraDir) return [];
    const prefix = `${bundle.infraDir}/`;
    return bundle.files
        .filter((f) => f.path.startsWith(prefix) && f.path.endsWith('.tf') && f.path !== `${prefix}backend.tf`)
        .map((f) => ({ name: f.path.slice(prefix.length), content: f.content }));
}

/** The same files for a real account, with `backend.tf`: there the state lives in the customer's bucket. */
export function cloudFilesForJobs(bundle: { files: BundleFile[]; infraDir: string | null }): Array<{ name: string; content: string }> {
    const prefix = `${bundle.infraDir}/`;
    return bundle.files
        .filter((f) => f.path.startsWith(prefix) && f.path.endsWith('.tf'))
        .map((f) => ({ name: f.path.slice(prefix.length), content: f.content }));
}
