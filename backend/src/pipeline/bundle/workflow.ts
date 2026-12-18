import { BundleContext, BundleFile, lines } from './common';

/** Third-party actions pinned to the commit of their latest release (checked December 2026). */
export const ACTIONS = {
    checkout: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
    buildx: 'docker/setup-buildx-action@f87e5991a6d7451dcb8d9637bfbc97413f497069 # v4.4.1',
    login: 'docker/login-action@8aa5831fb8d48d8f76594c7ddde61ae58019f550 # v4.8.0',
    buildPush: 'docker/build-push-action@c3c9e263c25d99ce0380d002d59b67737d91b0dc # v7.4.0',
    awsCredentials: 'aws-actions/configure-aws-credentials@789683517d297d8e6dae7a179e3ab5483a61a739 # v6.3.3',
    ecrLogin: 'aws-actions/amazon-ecr-login@4e2d8e39d7a39068ab482ed3757ebcfbe06f5e47 # v2.2.1',
    gcpAuth: 'google-github-actions/auth@7c6bc770dae815cd3e89ee6cdf493a5fab2cc093 # v3.0.0',
    gcloud: 'google-github-actions/setup-gcloud@aa5489c8933f4cc7a4f7d45035b3b1440c9c10db # v3.0.1',
    azureLogin: 'azure/login@a641126d1b8aa4d1fa005f4f92df94a3a4c4c906 # v3.1.0',
    tofu: 'opentofu/setup-opentofu@a1320f892987e89d278cc92dc5adc984fb93aca4 # v2.0.2',
    trivy: 'aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25 # v0.36.0',
};

const TOFU_VERSION = '1.13.x';

function setupTofu(): string {
    return lines('      - name: Set up OpenTofu', `        uses: ${ACTIONS.tofu}`, '        with:', `          tofu_version: ${TOFU_VERSION}`);
}

/** The folder the image is built from: the service's folder in a monorepo, otherwise the repository root. */
const dirOf = (c: BundleContext) => c.analysis.directory || '.';

/** Where the workflow goes. A service in a monorepo gets a workflow of its own, so two services do not overwrite each other's. */
export function workflowPath(c: BundleContext): string {
    return `.github/workflows/${c.analysis.directory ? `deploy-${c.slug}` : 'deploy'}.yml`;
}

function buildAndPush(context: string, tags: string, id = 'image'): string {
    return lines(
        `      - name: Set up Buildx`,
        `        uses: ${ACTIONS.buildx}`,
        '      - name: Build and push the image',
        `        id: ${id}`,
        `        uses: ${ACTIONS.buildPush}`,
        '        with:',
        `          context: ${context}`,
        '          push: true',
        `          tags: ${tags}`,
        '          provenance: mode=max',
        '          sbom: true',
        '          cache-from: type=gha',
        '          cache-to: type=gha,mode=max',
    );
}

function deploySteps(c: BundleContext, image: string): { env: string[]; steps: string; extraPermissions: string[] } {
    const { provider, region } = c.target;
    if (provider === 'aws') {
        return {
            env: ['TF_STATE_BUCKET: ${{ vars.TF_STATE_BUCKET }}'],
            extraPermissions: [],
            steps: lines(
                '      - name: Sign in to AWS (OIDC, no stored keys)',
                `        uses: ${ACTIONS.awsCredentials}`,
                '        with:',
                '          role-to-assume: ${{ vars.AWS_DEPLOY_ROLE_ARN }}',
                `          aws-region: ${region}`,
                setupTofu(),
                '      - name: Initialise state',
                `        run: tofu -chdir=infra init -input=false -backend-config="bucket=$TF_STATE_BUCKET" -backend-config="key=${c.name}.tfstate" -backend-config="region=${region}"`,
                '      - name: Create the registry on the first run',
                '        run: tofu -chdir=infra apply -auto-approve -input=false -target=aws_ecr_repository.app',
                '      - name: Sign in to ECR',
                '        id: ecr',
                `        uses: ${ACTIONS.ecrLogin}`,
                buildAndPush(dirOf(c), `\${{ steps.ecr.outputs.registry }}/${c.name}:\${{ github.sha }}`),
                '      - name: Roll out the new image',
                '        run: tofu -chdir=infra apply -auto-approve -input=false -var="image_tag=${{ github.sha }}"',
            ),
        };
    }
    if (provider === 'gcp') {
        const registry = `${region}-docker.pkg.dev`;
        return {
            env: ['TF_STATE_BUCKET: ${{ vars.TF_STATE_BUCKET }}', 'TF_VAR_gcp_project: ${{ vars.GCP_PROJECT_ID }}'],
            extraPermissions: [],
            steps: lines(
                '      - name: Sign in to Google Cloud (Workload Identity Federation)',
                `        uses: ${ACTIONS.gcpAuth}`,
                '        with:',
                '          workload_identity_provider: ${{ vars.GCP_WORKLOAD_IDENTITY_PROVIDER }}',
                '          service_account: ${{ vars.GCP_DEPLOY_SERVICE_ACCOUNT }}',
                '      - name: Set up gcloud',
                `        uses: ${ACTIONS.gcloud}`,
                `      - name: Let Docker push to Artifact Registry`,
                `        run: gcloud auth configure-docker ${registry} --quiet`,
                setupTofu(),
                '      - name: Initialise state',
                '        run: tofu -chdir=infra init -input=false -backend-config="bucket=$TF_STATE_BUCKET"',
                '      - name: Create the registry on the first run',
                '        run: tofu -chdir=infra apply -auto-approve -input=false -target=google_artifact_registry_repository.app',
                buildAndPush(dirOf(c), `${registry}/\${{ vars.GCP_PROJECT_ID }}/${c.name}/app:\${{ github.sha }}`),
                '      - name: Roll out the new image',
                '        run: tofu -chdir=infra apply -auto-approve -input=false -var="image_tag=${{ github.sha }}"',
            ),
        };
    }
    if (provider === 'azure') {
        const acr = `${c.slug.replace(/-/g, '')}${c.envShort}acr`.slice(0, 50);
        return {
            env: [
                'ARM_USE_OIDC: "true"',
                'ARM_CLIENT_ID: ${{ vars.AZURE_CLIENT_ID }}',
                'ARM_TENANT_ID: ${{ vars.AZURE_TENANT_ID }}',
                'ARM_SUBSCRIPTION_ID: ${{ vars.AZURE_SUBSCRIPTION_ID }}',
                'TF_STATE_RESOURCE_GROUP: ${{ vars.TF_STATE_RESOURCE_GROUP }}',
                'TF_STATE_STORAGE_ACCOUNT: ${{ vars.TF_STATE_STORAGE_ACCOUNT }}',
            ],
            extraPermissions: [],
            steps: lines(
                '      - name: Sign in to Azure (OIDC federated credential)',
                `        uses: ${ACTIONS.azureLogin}`,
                '        with:',
                '          client-id: ${{ vars.AZURE_CLIENT_ID }}',
                '          tenant-id: ${{ vars.AZURE_TENANT_ID }}',
                '          subscription-id: ${{ vars.AZURE_SUBSCRIPTION_ID }}',
                setupTofu(),
                '      - name: Initialise state',
                '        run: tofu -chdir=infra init -input=false -backend-config="resource_group_name=$TF_STATE_RESOURCE_GROUP" -backend-config="storage_account_name=$TF_STATE_STORAGE_ACCOUNT" -backend-config="container_name=tfstate"',
                '      - name: Create the registry on the first run',
                '        run: tofu -chdir=infra apply -auto-approve -input=false -target=azurerm_container_registry.main',
                '      - name: Sign in to the registry',
                `        run: az acr login --name ${acr}`,
                buildAndPush(dirOf(c), `${acr}.azurecr.io/app:\${{ github.sha }}`),
                '      - name: Roll out the new image',
                '        run: tofu -chdir=infra apply -auto-approve -input=false -var="image_tag=${{ github.sha }}"',
            ),
        };
    }
    // Kubernetes: push to GitHub Container Registry, apply the manifests, pin the Deployment to the pushed digest
    return {
        env: [],
        extraPermissions: ['packages: write'],
        steps: lines(
            '      - name: Sign in to GitHub Container Registry',
            `        uses: ${ACTIONS.login}`,
            '        with:',
            '          registry: ghcr.io',
            '          username: ${{ github.actor }}',
            '          password: ${{ secrets.GITHUB_TOKEN }}',
            buildAndPush(dirOf(c), `${image}:\${{ github.sha }}`),
            '      - name: Apply manifests and roll out',
            '        env:',
            '          KUBECONFIG_DATA: ${{ secrets.KUBECONFIG }}',
            '          DIGEST: ${{ steps.image.outputs.digest }}',
            '        run: |',
            '          umask 077',
            '          printf \'%s\' "$KUBECONFIG_DATA" > "$RUNNER_TEMP/kubeconfig"',
            '          export KUBECONFIG="$RUNNER_TEMP/kubeconfig"',
            '          kubectl apply -f k8s/namespace.yaml',
            '          kubectl apply -f k8s/',
            `          kubectl -n ${c.name} set image deployment/${c.slug} app=${image}@"$DIGEST"`,
            `          kubectl -n ${c.name} rollout status deployment/${c.slug} --timeout=5m`,
        ),
    };
}

export function workflowFile(c: BundleContext, image: string): BundleFile {
    const branch = c.analysis.ref || 'main';
    const deploy = deploySteps(c, image);
    const hasInfra = c.target.provider !== 'kubernetes';
    const dir = c.analysis.directory || null;
    const path = workflowPath(c);
    // in a monorepo the workflow runs for changes to its service only, and its commands run in that folder
    const paths = dir ? [`      - ${JSON.stringify(`${dir}/**`)}`, `      - ${JSON.stringify(path)}`] : [];
    const content = lines(
        `# Generated by Orbitron for ${c.analysis.repo}${dir ? `, folder ${dir}` : ''} (${c.target.provider}, ${c.target.environment}).`,
        '# Pull requests are built and scanned. Pushes to the default branch also deploy, through the GitHub',
        `# environment "${c.target.environment}"; add required reviewers to that environment to gate releases.`,
        // each service of a monorepo is told apart in the Actions tab
        `name: ${dir ? `deploy ${c.slug}` : 'deploy'}`,
        '',
        'on:',
        '  pull_request:',
        dir ? '    paths:' : null,
        ...paths,
        '  push:',
        `    branches: [${JSON.stringify(branch)}]`,
        dir ? '    paths:' : null,
        ...paths,
        '  workflow_dispatch:',
        '',
        'permissions:',
        '  contents: read',
        '',
        dir ? 'defaults:' : null,
        dir ? '  run:' : null,
        dir ? `    working-directory: ${JSON.stringify(dir)}` : null,
        dir ? '' : null,
        'concurrency:',
        `  group: deploy-${dir ? `${c.slug}-` : ''}\${{ github.ref }}`,
        "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
        '',
        'jobs:',
        '  verify:',
        '    runs-on: ubuntu-24.04',
        '    steps:',
        '      - name: Check out',
        `        uses: ${ACTIONS.checkout}`,
        '        with:',
        '          persist-credentials: false',
        '      - name: Set up Buildx',
        `        uses: ${ACTIONS.buildx}`,
        '      - name: Build the image',
        `        uses: ${ACTIONS.buildPush}`,
        '        with:',
        `          context: ${dirOf(c)}`,
        '          load: true',
        '          push: false',
        '          tags: app:${{ github.sha }}',
        '          cache-from: type=gha',
        '          cache-to: type=gha,mode=max',
        '      - name: Scan the image for known vulnerabilities',
        `        uses: ${ACTIONS.trivy}`,
        '        with:',
        '          image-ref: app:${{ github.sha }}',
        '          severity: CRITICAL,HIGH',
        '          ignore-unfixed: true',
        '          exit-code: "1"',
        '      - name: Scan Dockerfile and infrastructure code',
        `        uses: ${ACTIONS.trivy}`,
        '        with:',
        '          scan-type: config',
        `          scan-ref: ${dirOf(c)}`,
        '          severity: CRITICAL,HIGH',
        '          exit-code: "1"',
        hasInfra ? setupTofu() : null,
        hasInfra ? '      - name: Validate infrastructure code' : null,
        hasInfra ? '        run: tofu -chdir=infra init -backend=false -input=false && tofu -chdir=infra validate' : null,
        '',
        '  deploy:',
        '    needs: verify',
        "    if: github.event_name != 'pull_request'",
        '    runs-on: ubuntu-24.04',
        `    environment: ${c.target.environment}`,
        '    permissions:',
        '      contents: read',
        '      id-token: write',
        ...deploy.extraPermissions.map((p) => `      ${p}`),
        deploy.env.length ? '    env:' : null,
        ...deploy.env.map((e) => `      ${e}`),
        '    steps:',
        '      - name: Check out',
        `        uses: ${ACTIONS.checkout}`,
        '        with:',
        '          persist-credentials: false',
        deploy.steps,
        '',
    );
    return { path, content, language: 'yaml', origin: 'generated' };
}
